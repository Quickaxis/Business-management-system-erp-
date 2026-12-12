import {
  CapacitorSQLite,
  SQLiteConnection,
  type SQLiteDBConnection,
} from "@capacitor-community/sqlite";
import type {
  CachedRecord,
  OfflineEntityType,
  OfflineSession,
  OfflineStore,
  OfflineWorkspaceSummary,
  OutboxItem,
  OutboxStatus,
} from "./types";

const DB_NAME = "bizflow_offline_v1";

/**
 * Native Android SQLite OfflineStore backed by @capacitor-community/sqlite.
 * Isolates all cached records and outbox mutations by (user_id, workspace_id).
 */
export class SqliteOfflineStore implements OfflineStore {
  readonly driver = "sqlite" as const;
  private sqlite = new SQLiteConnection(CapacitorSQLite);
  private db: SQLiteDBConnection | null = null;
  private initPromise: Promise<void> | null = null;

  async init(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      const conn = await this.sqlite.createConnection(
        DB_NAME,
        false,
        "no-encryption",
        1,
        false,
      );
      await conn.open();
      await conn.execute(`
        CREATE TABLE IF NOT EXISTS offline_sessions (
          user_id TEXT PRIMARY KEY NOT NULL,
          email TEXT NOT NULL,
          active_workspace_id TEXT,
          workspaces_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS records_cache (
          user_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          record_id TEXT NOT NULL,
          data_json TEXT NOT NULL,
          server_updated_at TEXT,
          cached_at TEXT NOT NULL,
          PRIMARY KEY (user_id, workspace_id, entity_type, record_id)
        );
        CREATE INDEX IF NOT EXISTS idx_records_cache_scope
          ON records_cache (user_id, workspace_id, entity_type);
        CREATE TABLE IF NOT EXISTS outbox (
          id TEXT PRIMARY KEY NOT NULL,
          user_id TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          operation TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          client_dedupe_key TEXT NOT NULL,
          base_updated_at TEXT,
          status TEXT NOT NULL,
          attempt_count INTEGER NOT NULL DEFAULT 0,
          next_retry_at TEXT,
          last_error TEXT,
          server_conflict_json TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_outbox_user_status
          ON outbox (user_id, workspace_id, status, created_at);
      `);
      this.db = conn;
    })();
    return this.initPromise;
  }

  private async getDb(): Promise<SQLiteDBConnection> {
    await this.init();
    if (!this.db) {
      throw new Error("SQLite database failed to initialize.");
    }
    return this.db;
  }

  async saveSession(session: OfflineSession): Promise<void> {
    const db = await this.getDb();
    await db.run(
      `INSERT OR REPLACE INTO offline_sessions (user_id, email, active_workspace_id, workspaces_json, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
      [
        session.userId,
        session.email,
        session.activeWorkspaceId,
        JSON.stringify(session.workspaces),
        session.updatedAt,
      ],
    );
  }

  async getLastSession(): Promise<OfflineSession | null> {
    const db = await this.getDb();
    const res = await db.query(
      `SELECT user_id, email, active_workspace_id, workspaces_json, updated_at
       FROM offline_sessions
       ORDER BY updated_at DESC
       LIMIT 1`,
    );
    const row = res.values?.[0] as
      | {
          user_id: string;
          email: string;
          active_workspace_id: string | null;
          workspaces_json: string;
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      userId: row.user_id,
      email: row.email,
      activeWorkspaceId: row.active_workspace_id,
      workspaces: JSON.parse(row.workspaces_json) as OfflineWorkspaceSummary[],
      updatedAt: row.updated_at,
    };
  }

  async clearUserCache(userId: string): Promise<void> {
    const db = await this.getDb();
    await db.run(`DELETE FROM offline_sessions WHERE user_id = ?`, [userId]);
    await db.run(`DELETE FROM records_cache WHERE user_id = ?`, [userId]);
    await db.run(`DELETE FROM outbox WHERE user_id = ?`, [userId]);
  }

  async upsertCachedRecords<T = Record<string, unknown>>(
    records: CachedRecord<T>[],
  ): Promise<void> {
    if (records.length === 0) return;
    const db = await this.getDb();
    for (const r of records) {
      await db.run(
        `INSERT OR REPLACE INTO records_cache
         (user_id, workspace_id, entity_type, record_id, data_json, server_updated_at, cached_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          r.userId,
          r.workspaceId,
          r.entityType,
          r.recordId,
          JSON.stringify(r.data),
          r.serverUpdatedAt,
          r.cachedAt,
        ],
      );
    }
  }

  async getCachedRecords<T = Record<string, unknown>>(
    userId: string,
    workspaceId: string,
    entityType: OfflineEntityType,
    limit = 200,
  ): Promise<CachedRecord<T>[]> {
    const db = await this.getDb();
    const res = await db.query(
      `SELECT user_id, workspace_id, entity_type, record_id, data_json, server_updated_at, cached_at
       FROM records_cache
       WHERE user_id = ? AND workspace_id = ? AND entity_type = ?
       LIMIT ?`,
      [userId, workspaceId, entityType, Math.max(1, limit)],
    );
    const rows = (res.values ?? []) as Array<{
      user_id: string;
      workspace_id: string;
      entity_type: OfflineEntityType;
      record_id: string;
      data_json: string;
      server_updated_at: string | null;
      cached_at: string;
    }>;
    return rows.map((row) => ({
      userId: row.user_id,
      workspaceId: row.workspace_id,
      entityType: row.entity_type,
      recordId: row.record_id,
      data: JSON.parse(row.data_json) as T,
      serverUpdatedAt: row.server_updated_at,
      cachedAt: row.cached_at,
    }));
  }

  async deleteCachedRecord(
    userId: string,
    workspaceId: string,
    entityType: OfflineEntityType,
    recordId: string,
  ): Promise<void> {
    const db = await this.getDb();
    await db.run(
      `DELETE FROM records_cache
       WHERE user_id = ? AND workspace_id = ? AND entity_type = ? AND record_id = ?`,
      [userId, workspaceId, entityType, recordId],
    );
  }

  async enqueueOutbox(item: OutboxItem): Promise<void> {
    const db = await this.getDb();
    await db.run(
      `INSERT OR REPLACE INTO outbox
       (id, user_id, workspace_id, entity_type, operation, payload_json, client_dedupe_key,
        base_updated_at, status, attempt_count, next_retry_at, last_error, server_conflict_json,
        created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        item.id,
        item.userId,
        item.workspaceId,
        item.entityType,
        item.operation,
        JSON.stringify(item.payload),
        item.clientDedupeKey,
        item.baseUpdatedAt,
        item.status,
        item.attemptCount,
        item.nextRetryAt,
        item.lastError,
        item.serverConflictData ? JSON.stringify(item.serverConflictData) : null,
        item.createdAt,
        item.updatedAt,
      ],
    );
  }

  async listOutbox(
    userId: string,
    workspaceId?: string,
    statuses?: OutboxStatus[],
  ): Promise<OutboxItem[]> {
    const db = await this.getDb();
    const res = await db.query(
      `SELECT * FROM outbox WHERE user_id = ? ORDER BY created_at ASC`,
      [userId],
    );
    const rows = (res.values ?? []) as Array<{
      id: string;
      user_id: string;
      workspace_id: string;
      entity_type: OfflineEntityType;
      operation: OutboxItem["operation"];
      payload_json: string;
      client_dedupe_key: string;
      base_updated_at: string | null;
      status: OutboxStatus;
      attempt_count: number;
      next_retry_at: string | null;
      last_error: string | null;
      server_conflict_json: string | null;
      created_at: string;
      updated_at: string;
    }>;

    return rows
      .filter((r) => (!workspaceId ? true : r.workspace_id === workspaceId))
      .filter((r) => (!statuses ? true : statuses.includes(r.status)))
      .map((r) => ({
        id: r.id,
        userId: r.user_id,
        workspaceId: r.workspace_id,
        entityType: r.entity_type,
        operation: r.operation,
        payload: JSON.parse(r.payload_json) as Record<string, unknown>,
        clientDedupeKey: r.client_dedupe_key,
        baseUpdatedAt: r.base_updated_at,
        status: r.status,
        attemptCount: r.attempt_count,
        nextRetryAt: r.next_retry_at,
        lastError: r.last_error,
        serverConflictData: r.server_conflict_json
          ? (JSON.parse(r.server_conflict_json) as Record<string, unknown>)
          : null,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }));
  }

  async updateOutboxItem(
    id: string,
    userId: string,
    patch: Partial<OutboxItem>,
  ): Promise<void> {
    const existing = (await this.listOutbox(userId)).find((x) => x.id === id);
    if (!existing) return;
    await this.enqueueOutbox({ ...existing, ...patch });
  }

  async removeOutboxItem(id: string, userId: string): Promise<void> {
    const db = await this.getDb();
    await db.run(`DELETE FROM outbox WHERE id = ? AND user_id = ?`, [
      id,
      userId,
    ]);
  }
}

