import type {
  CachedRecord,
  OfflineEntityType,
  OfflineSession,
  OfflineStore,
  OutboxItem,
  OutboxStatus,
} from "./types.ts";

const DB_NAME = "bizflow_offline_v1";
const DB_VERSION = 1;

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

/**
 * Browser/web fallback OfflineStore backed by IndexedDB, isolated by userId + workspaceId.
 */
export class IndexedDbOfflineStore implements OfflineStore {
  readonly driver = "indexeddb" as const;
  private dbPromise: Promise<IDBDatabase> | null = null;

  async init(): Promise<void> {
    await this.getDb();
  }

  private getDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("sessions")) {
          db.createObjectStore("sessions", { keyPath: "userId" });
        }
        if (!db.objectStoreNames.contains("records_cache")) {
          const store = db.createObjectStore("records_cache", {
            keyPath: ["userId", "workspaceId", "entityType", "recordId"],
          });
          store.createIndex(
            "by_scope",
            ["userId", "workspaceId", "entityType"],
            { unique: false },
          );
        }
        if (!db.objectStoreNames.contains("outbox")) {
          const outbox = db.createObjectStore("outbox", { keyPath: "id" });
          outbox.createIndex("by_user", "userId", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () =>
        reject(req.error ?? new Error("Failed to open IndexedDB"));
    });
    return this.dbPromise;
  }

  async saveSession(session: OfflineSession): Promise<void> {
    const db = await this.getDb();
    const tx = db.transaction("sessions", "readwrite");
    tx.objectStore("sessions").put(session);
    await txDone(tx);
  }

  async getLastSession(): Promise<OfflineSession | null> {
    const db = await this.getDb();
    const tx = db.transaction("sessions", "readonly");
    const all = (await reqToPromise(
      tx.objectStore("sessions").getAll(),
    )) as OfflineSession[];
    if (all.length === 0) return null;
    all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return all[0] ?? null;
  }

  async clearUserCache(userId: string): Promise<void> {
    const db = await this.getDb();
    const tx = db.transaction(
      ["sessions", "records_cache", "outbox"],
      "readwrite",
    );
    tx.objectStore("sessions").delete(userId);

    const cacheStore = tx.objectStore("records_cache");
    const cacheAll = (await reqToPromise(cacheStore.getAll())) as CachedRecord[];
    for (const r of cacheAll) {
      if (r.userId === userId) {
        cacheStore.delete([r.userId, r.workspaceId, r.entityType, r.recordId]);
      }
    }

    const outboxStore = tx.objectStore("outbox");
    const outboxAll = (await reqToPromise(outboxStore.getAll())) as OutboxItem[];
    for (const item of outboxAll) {
      if (item.userId === userId) {
        outboxStore.delete(item.id);
      }
    }
    await txDone(tx);
  }

  async upsertCachedRecords<T = Record<string, unknown>>(
    records: CachedRecord<T>[],
  ): Promise<void> {
    if (records.length === 0) return;
    const db = await this.getDb();
    const tx = db.transaction("records_cache", "readwrite");
    const store = tx.objectStore("records_cache");
    for (const rec of records) {
      store.put(rec);
    }
    await txDone(tx);
  }

  async getCachedRecords<T = Record<string, unknown>>(
    userId: string,
    workspaceId: string,
    entityType: OfflineEntityType,
    limit = 200,
  ): Promise<CachedRecord<T>[]> {
    const db = await this.getDb();
    const tx = db.transaction("records_cache", "readonly");
    const idx = tx.objectStore("records_cache").index("by_scope");
    const rows = (await reqToPromise(
      idx.getAll([userId, workspaceId, entityType]),
    )) as CachedRecord<T>[];
    return rows.slice(0, Math.max(1, limit));
  }

  async deleteCachedRecord(
    userId: string,
    workspaceId: string,
    entityType: OfflineEntityType,
    recordId: string,
  ): Promise<void> {
    const db = await this.getDb();
    const tx = db.transaction("records_cache", "readwrite");
    tx.objectStore("records_cache").delete([
      userId,
      workspaceId,
      entityType,
      recordId,
    ]);
    await txDone(tx);
  }

  async enqueueOutbox(item: OutboxItem): Promise<void> {
    const db = await this.getDb();
    const tx = db.transaction("outbox", "readwrite");
    tx.objectStore("outbox").put(item);
    await txDone(tx);
  }

  async listOutbox(
    userId: string,
    workspaceId?: string,
    statuses?: OutboxStatus[],
  ): Promise<OutboxItem[]> {
    const db = await this.getDb();
    const tx = db.transaction("outbox", "readonly");
    const idx = tx.objectStore("outbox").index("by_user");
    const rows = (await reqToPromise(idx.getAll(userId))) as OutboxItem[];
    return rows
      .filter((r) => (!workspaceId ? true : r.workspaceId === workspaceId))
      .filter((r) => (!statuses ? true : statuses.includes(r.status)))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async updateOutboxItem(
    id: string,
    userId: string,
    patch: Partial<OutboxItem>,
  ): Promise<void> {
    const db = await this.getDb();
    const tx = db.transaction("outbox", "readwrite");
    const store = tx.objectStore("outbox");
    const existing = (await reqToPromise(store.get(id))) as
      | OutboxItem
      | undefined;
    if (!existing || existing.userId !== userId) return;
    store.put({ ...existing, ...patch });
    await txDone(tx);
  }

  async removeOutboxItem(id: string, userId: string): Promise<void> {
    const db = await this.getDb();
    const tx = db.transaction("outbox", "readwrite");
    const store = tx.objectStore("outbox");
    const existing = (await reqToPromise(store.get(id))) as
      | OutboxItem
      | undefined;
    if (existing && existing.userId === userId) {
      store.delete(id);
    }
    await txDone(tx);
  }
}

/**
 * In-memory OfflineStore for SSR and automated Node unit tests.
 */
export class MemoryOfflineStore implements OfflineStore {
  readonly driver = "memory" as const;
  private sessions = new Map<string, OfflineSession>();
  private cache = new Map<string, CachedRecord>();
  private outbox = new Map<string, OutboxItem>();

  async init(): Promise<void> {}

  async saveSession(session: OfflineSession): Promise<void> {
    this.sessions.set(session.userId, session);
  }

  async getLastSession(): Promise<OfflineSession | null> {
    const all = Array.from(this.sessions.values()).sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
    return all[0] ?? null;
  }

  async clearUserCache(userId: string): Promise<void> {
    this.sessions.delete(userId);
    for (const [k, v] of this.cache.entries()) {
      if (v.userId === userId) this.cache.delete(k);
    }
    for (const [k, v] of this.outbox.entries()) {
      if (v.userId === userId) this.outbox.delete(k);
    }
  }

  private cacheKey(
    userId: string,
    workspaceId: string,
    entityType: OfflineEntityType,
    recordId: string,
  ): string {
    return `${userId}::${workspaceId}::${entityType}::${recordId}`;
  }

  async upsertCachedRecords<T = Record<string, unknown>>(
    records: CachedRecord<T>[],
  ): Promise<void> {
    for (const r of records) {
      this.cache.set(
        this.cacheKey(r.userId, r.workspaceId, r.entityType, r.recordId),
        r as CachedRecord,
      );
    }
  }

  async getCachedRecords<T = Record<string, unknown>>(
    userId: string,
    workspaceId: string,
    entityType: OfflineEntityType,
    limit = 200,
  ): Promise<CachedRecord<T>[]> {
    const out: CachedRecord<T>[] = [];
    for (const r of this.cache.values()) {
      if (
        r.userId === userId &&
        r.workspaceId === workspaceId &&
        r.entityType === entityType
      ) {
        out.push(r as CachedRecord<T>);
        if (out.length >= limit) break;
      }
    }
    return out;
  }

  async deleteCachedRecord(
    userId: string,
    workspaceId: string,
    entityType: OfflineEntityType,
    recordId: string,
  ): Promise<void> {
    this.cache.delete(this.cacheKey(userId, workspaceId, entityType, recordId));
  }

  async enqueueOutbox(item: OutboxItem): Promise<void> {
    this.outbox.set(item.id, item);
  }

  async listOutbox(
    userId: string,
    workspaceId?: string,
    statuses?: OutboxStatus[],
  ): Promise<OutboxItem[]> {
    return Array.from(this.outbox.values())
      .filter((r) => r.userId === userId)
      .filter((r) => (!workspaceId ? true : r.workspaceId === workspaceId))
      .filter((r) => (!statuses ? true : statuses.includes(r.status)))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async updateOutboxItem(
    id: string,
    userId: string,
    patch: Partial<OutboxItem>,
  ): Promise<void> {
    const existing = this.outbox.get(id);
    if (!existing || existing.userId !== userId) return;
    this.outbox.set(id, { ...existing, ...patch });
  }

  async removeOutboxItem(id: string, userId: string): Promise<void> {
    const existing = this.outbox.get(id);
    if (existing && existing.userId === userId) {
      this.outbox.delete(id);
    }
  }
}
