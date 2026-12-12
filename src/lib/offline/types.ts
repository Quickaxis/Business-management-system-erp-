export type OfflineEntityType =
  | "task"
  | "transaction"
  | "obligation"
  | "person"
  | "lead"
  | "document"
  | "workspace"
  | "project"
  | "property"
  | "budget"
  | "ai_job";

export type OutboxOperation =
  | "create_task"
  | "update_task_status"
  | "create_transaction"
  | "create_person"
  | "create_lead";

export type OutboxStatus =
  | "pending"
  | "syncing"
  | "synced"
  | "failed"
  | "conflict";

export type SyncState = "offline" | "syncing" | "synced" | "error";

export interface OfflineWorkspaceSummary {
  id: string;
  name: string;
  kind: string;
  role: string;
  accentHex?: string;
}

export interface OfflineSession {
  userId: string;
  email: string;
  activeWorkspaceId: string | null;
  workspaces: OfflineWorkspaceSummary[];
  updatedAt: string;
}

export interface CachedRecord<T = Record<string, unknown>> {
  userId: string;
  workspaceId: string;
  entityType: OfflineEntityType;
  recordId: string;
  data: T;
  serverUpdatedAt: string | null;
  cachedAt: string;
}

export interface OutboxItem {
  id: string;
  userId: string;
  workspaceId: string;
  entityType: OfflineEntityType;
  operation: OutboxOperation;
  payload: Record<string, unknown>;
  clientDedupeKey: string;
  baseUpdatedAt: string | null;
  status: OutboxStatus;
  attemptCount: number;
  nextRetryAt: string | null;
  lastError: string | null;
  serverConflictData: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface OfflineStore {
  readonly driver: "sqlite" | "indexeddb" | "memory";
  init(): Promise<void>;
  saveSession(session: OfflineSession): Promise<void>;
  getLastSession(): Promise<OfflineSession | null>;
  clearUserCache(userId: string): Promise<void>;

  upsertCachedRecords<T = Record<string, unknown>>(
    records: CachedRecord<T>[],
  ): Promise<void>;
  getCachedRecords<T = Record<string, unknown>>(
    userId: string,
    workspaceId: string,
    entityType: OfflineEntityType,
    limit?: number,
  ): Promise<CachedRecord<T>[]>;
  deleteCachedRecord(
    userId: string,
    workspaceId: string,
    entityType: OfflineEntityType,
    recordId: string,
  ): Promise<void>;

  enqueueOutbox(item: OutboxItem): Promise<void>;
  listOutbox(
    userId: string,
    workspaceId?: string,
    statuses?: OutboxStatus[],
  ): Promise<OutboxItem[]>;
  updateOutboxItem(
    id: string,
    userId: string,
    patch: Partial<
      Pick<
        OutboxItem,
        | "status"
        | "attemptCount"
        | "nextRetryAt"
        | "lastError"
        | "serverConflictData"
        | "payload"
        | "baseUpdatedAt"
        | "updatedAt"
      >
    >,
  ): Promise<void>;
  removeOutboxItem(id: string, userId: string): Promise<void>;
}

