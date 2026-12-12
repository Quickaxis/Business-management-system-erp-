import {
  leadCreateSchema,
  normalizeMobileNumber,
  personCreateSchema,
  TASK_STATUSES,
  taskCreateSchema,
  transactionCreateSchema,
} from "../validation/business-schemas.ts";
import type { OfflineStore, OutboxItem } from "./types.ts";

export interface SyncTaskRow {
  id: string;
  workspace_id: string;
  title: string;
  description: string | null;
  due_at: string | null;
  priority: string;
  status: string;
  completed_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface SyncTransport {
  findMatchingTask(params: {
    workspaceId: string;
    userId: string;
    title: string;
    dueAtIso: string | null;
    createdAfterIso: string;
  }): Promise<{ data: SyncTaskRow | null; error: string | null }>;

  insertTask(row: {
    workspace_id: string;
    title: string;
    description: string | null;
    due_at: string | null;
    priority: string;
    status: string;
    person_id: string | null;
    lead_id: string | null;
    project_id: string | null;
    created_by: string;
  }): Promise<{ data: SyncTaskRow | null; error: string | null }>;

  getTaskById(
    taskId: string,
    workspaceId: string,
  ): Promise<{ data: SyncTaskRow | null; error: string | null }>;

  updateTaskStatus(params: {
    taskId: string;
    workspaceId: string;
    status: string;
    completedAt: string | null;
  }): Promise<{ data: SyncTaskRow | null; error: string | null }>;

  findMatchingTransaction?(params: {
    workspaceId: string;
    userId: string;
    direction: string;
    amount: number;
    transactionDate: string;
    createdAfterIso: string;
  }): Promise<{ data: Record<string, unknown> | null; error: string | null }>;

  insertTransaction?(
    row: Record<string, unknown>,
  ): Promise<{ data: Record<string, unknown> | null; error: string | null }>;

  findMatchingPerson?(params: {
    workspaceId: string;
    fullName: string;
    normalizedMobile: string | null;
  }): Promise<{ data: Record<string, unknown> | null; error: string | null }>;

  insertPerson?(
    row: Record<string, unknown>,
  ): Promise<{ data: Record<string, unknown> | null; error: string | null }>;

  findMatchingLead?(params: {
    workspaceId: string;
    leadName: string;
    normalizedMobile: string | null;
  }): Promise<{ data: Record<string, unknown> | null; error: string | null }>;

  insertLead?(
    row: Record<string, unknown>,
  ): Promise<{ data: Record<string, unknown> | null; error: string | null }>;
}

export interface DrainOutboxResult {
  processed: number;
  synced: number;
  failed: number;
  conflicts: number;
  skipped: number;
  nextRetryDelaySeconds: number | null;
}

/**
 * Computes exponential backoff with deterministic floor/ceiling:
 * 5s, 10s, 20s, 40s, ... capped at 30 minutes (1800s).
 */
export function computeRetryDelayMs(attemptCount: number): number {
  const safeAttempts = Math.max(0, Math.min(attemptCount, 10));
  return Math.min(30 * 60 * 1000, 5000 * Math.pow(2, safeAttempts));
}

/**
 * Checks whether a newer server edit conflicts with an offline status update.
 */
export function hasTaskStatusConflict(params: {
  serverRow: Pick<SyncTaskRow, "updated_at" | "status">;
  baseUpdatedAt: string | null;
  targetStatus: string;
}): boolean {
  const { serverRow, baseUpdatedAt, targetStatus } = params;
  if (!baseUpdatedAt) return false;
  const serverMs = Date.parse(serverRow.updated_at);
  const baseMs = Date.parse(baseUpdatedAt);
  if (Number.isNaN(serverMs) || Number.isNaN(baseMs)) return false;
  return serverMs > baseMs && serverRow.status !== targetStatus;
}

export function buildTaskDedupeKey(params: {
  workspaceId: string;
  title: string;
  dueAt: string | null;
  createdAtIso: string;
}): string {
  const normalizedTitle = params.title.trim().toLowerCase();
  const minuteBucket = params.createdAtIso.slice(0, 16);
  return `task:${params.workspaceId}:${normalizedTitle}:${params.dueAt ?? "none"}:${minuteBucket}`;
}

/**
 * Drains pending/due-failed outbox mutations for a single authenticated user.
 * Enforces Zod validation, duplicate prevention, conflict detection, and exponential backoff.
 */
export async function drainOutbox(params: {
  store: OfflineStore;
  transport: SyncTransport;
  userId: string;
  isOnline: boolean;
  now?: Date;
}): Promise<DrainOutboxResult> {
  const { store, transport, userId, isOnline } = params;
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();

  if (!isOnline) {
    return {
      processed: 0,
      synced: 0,
      failed: 0,
      conflicts: 0,
      skipped: 0,
      nextRetryDelaySeconds: null,
    };
  }

  const items = await store.listOutbox(userId, undefined, ["pending", "failed"]);
  let processed = 0;
  let synced = 0;
  let failed = 0;
  let conflicts = 0;
  let skipped = 0;
  let earliestRetryMs: number | null = null;

  for (const item of items) {
    if (item.userId !== userId) {
      skipped += 1;
      continue;
    }

    if (item.status === "failed" && item.nextRetryAt) {
      const retryAtMs = Date.parse(item.nextRetryAt);
      if (!Number.isNaN(retryAtMs) && retryAtMs > now.getTime()) {
        skipped += 1;
        earliestRetryMs =
          earliestRetryMs === null
            ? retryAtMs
            : Math.min(earliestRetryMs, retryAtMs);
        continue;
      }
    }

    processed += 1;
    await store.updateOutboxItem(item.id, userId, {
      status: "syncing",
      updatedAt: nowIso,
    });

    if (item.operation === "create_task") {
      const outcome = await syncCreateTask(store, transport, item, userId, now);
      if (outcome.kind === "synced") synced += 1;
      else {
        failed += 1;
        if (outcome.nextRetryAtMs !== null) {
          earliestRetryMs =
            earliestRetryMs === null
              ? outcome.nextRetryAtMs
              : Math.min(earliestRetryMs, outcome.nextRetryAtMs);
        }
      }
      continue;
    }

    if (item.operation === "update_task_status") {
      const outcome = await syncUpdateTaskStatus(
        store,
        transport,
        item,
        userId,
        now,
      );
      if (outcome.kind === "synced") synced += 1;
      else if (outcome.kind === "conflict") conflicts += 1;
      else {
        failed += 1;
        if (outcome.nextRetryAtMs !== null) {
          earliestRetryMs =
            earliestRetryMs === null
              ? outcome.nextRetryAtMs
              : Math.min(earliestRetryMs, outcome.nextRetryAtMs);
        }
      }
      continue;
    }

    if (item.operation === "create_transaction") {
      const outcome = await syncCreateTransaction(
        store,
        transport,
        item,
        userId,
        now,
      );
      if (outcome.kind === "synced") synced += 1;
      else {
        failed += 1;
        if (outcome.nextRetryAtMs !== null) {
          earliestRetryMs =
            earliestRetryMs === null
              ? outcome.nextRetryAtMs
              : Math.min(earliestRetryMs, outcome.nextRetryAtMs);
        }
      }
      continue;
    }

    if (item.operation === "create_person") {
      const outcome = await syncCreatePerson(store, transport, item, userId, now);
      if (outcome.kind === "synced") synced += 1;
      else {
        failed += 1;
        if (outcome.nextRetryAtMs !== null) {
          earliestRetryMs =
            earliestRetryMs === null
              ? outcome.nextRetryAtMs
              : Math.min(earliestRetryMs, outcome.nextRetryAtMs);
        }
      }
      continue;
    }

    if (item.operation === "create_lead") {
      const outcome = await syncCreateLead(store, transport, item, userId, now);
      if (outcome.kind === "synced") synced += 1;
      else {
        failed += 1;
        if (outcome.nextRetryAtMs !== null) {
          earliestRetryMs =
            earliestRetryMs === null
              ? outcome.nextRetryAtMs
              : Math.min(earliestRetryMs, outcome.nextRetryAtMs);
        }
      }
      continue;
    }

    skipped += 1;
  }

  return {
    processed,
    synced,
    failed,
    conflicts,
    skipped,
    nextRetryDelaySeconds:
      earliestRetryMs === null
        ? null
        : Math.max(5, Math.ceil((earliestRetryMs - now.getTime()) / 1000)),
  };
}

async function syncCreateTask(
  store: OfflineStore,
  transport: SyncTransport,
  item: OutboxItem,
  userId: string,
  now: Date,
): Promise<{ kind: "synced" | "failed"; nextRetryAtMs: number | null }> {
  const parsed = taskCreateSchema.safeParse(item.payload);
  if (!parsed.success) {
    await store.updateOutboxItem(item.id, userId, {
      status: "failed",
      attemptCount: item.attemptCount + 1,
      nextRetryAt: null,
      lastError: parsed.error.issues[0]?.message ?? "Invalid task payload.",
      updatedAt: now.toISOString(),
    });
    return { kind: "failed", nextRetryAtMs: null };
  }

  const dueAtIso = parsed.data.dueAt
    ? new Date(parsed.data.dueAt).toISOString()
    : null;
  const createdAfterIso = new Date(
    Date.parse(item.createdAt) - 5 * 60 * 1000,
  ).toISOString();

  const existing = await transport.findMatchingTask({
    workspaceId: parsed.data.workspaceId,
    userId,
    title: parsed.data.title,
    dueAtIso,
    createdAfterIso,
  });

  if (existing.error) {
    return markFailedWithBackoff(store, item, userId, existing.error, now);
  }

  let savedRow = existing.data;
  if (!savedRow) {
    const inserted = await transport.insertTask({
      workspace_id: parsed.data.workspaceId,
      title: parsed.data.title,
      description: parsed.data.description ?? null,
      due_at: dueAtIso,
      priority: parsed.data.priority,
      status: parsed.data.status,
      person_id: parsed.data.personId ?? null,
      lead_id: parsed.data.leadId ?? null,
      project_id: parsed.data.projectId ?? null,
      created_by: userId,
    });
    if (inserted.error || !inserted.data) {
      return markFailedWithBackoff(
        store,
        item,
        userId,
        inserted.error ?? "Unable to insert task.",
        now,
      );
    }
    savedRow = inserted.data;
  }

  const localTempId =
    typeof item.payload.localTempId === "string"
      ? item.payload.localTempId
      : null;
  if (localTempId) {
    await store.deleteCachedRecord(
      userId,
      parsed.data.workspaceId,
      "task",
      localTempId,
    );
  }

  await store.upsertCachedRecords([
    {
      userId,
      workspaceId: parsed.data.workspaceId,
      entityType: "task",
      recordId: savedRow.id,
      data: savedRow as unknown as Record<string, unknown>,
      serverUpdatedAt: savedRow.updated_at,
      cachedAt: now.toISOString(),
    },
  ]);

  await store.updateOutboxItem(item.id, userId, {
    status: "synced",
    lastError: null,
    nextRetryAt: null,
    updatedAt: now.toISOString(),
  });

  return { kind: "synced", nextRetryAtMs: null };
}

async function syncUpdateTaskStatus(
  store: OfflineStore,
  transport: SyncTransport,
  item: OutboxItem,
  userId: string,
  now: Date,
): Promise<{
  kind: "synced" | "failed" | "conflict";
  nextRetryAtMs: number | null;
}> {
  const taskId = typeof item.payload.taskId === "string" ? item.payload.taskId : "";
  const status = typeof item.payload.status === "string" ? item.payload.status : "";
  if (
    !taskId ||
    !TASK_STATUSES.includes(status as (typeof TASK_STATUSES)[number])
  ) {
    await store.updateOutboxItem(item.id, userId, {
      status: "failed",
      attemptCount: item.attemptCount + 1,
      nextRetryAt: null,
      lastError: "Invalid task status update.",
      updatedAt: now.toISOString(),
    });
    return { kind: "failed", nextRetryAtMs: null };
  }

  const current = await transport.getTaskById(taskId, item.workspaceId);
  if (current.error) {
    return markFailedWithBackoff(store, item, userId, current.error, now);
  }
  if (!current.data) {
    await store.updateOutboxItem(item.id, userId, {
      status: "conflict",
      lastError: "Task was deleted or moved on the server.",
      serverConflictData: { deleted: true },
      updatedAt: now.toISOString(),
    });
    return { kind: "conflict", nextRetryAtMs: null };
  }

  if (
    hasTaskStatusConflict({
      serverRow: current.data,
      baseUpdatedAt: item.baseUpdatedAt,
      targetStatus: status,
    })
  ) {
    await store.updateOutboxItem(item.id, userId, {
      status: "conflict",
      lastError: `Server task was updated (${current.data.status}) after your offline edit.`,
      serverConflictData: current.data as unknown as Record<string, unknown>,
      updatedAt: now.toISOString(),
    });
    return { kind: "conflict", nextRetryAtMs: null };
  }

  const updated = await transport.updateTaskStatus({
    taskId,
    workspaceId: item.workspaceId,
    status,
    completedAt: status === "completed" ? now.toISOString() : null,
  });
  if (updated.error || !updated.data) {
    return markFailedWithBackoff(
      store,
      item,
      userId,
      updated.error ?? "Unable to update task status.",
      now,
    );
  }

  await store.upsertCachedRecords([
    {
      userId,
      workspaceId: item.workspaceId,
      entityType: "task",
      recordId: updated.data.id,
      data: updated.data as unknown as Record<string, unknown>,
      serverUpdatedAt: updated.data.updated_at,
      cachedAt: now.toISOString(),
    },
  ]);

  await store.updateOutboxItem(item.id, userId, {
    status: "synced",
    lastError: null,
    nextRetryAt: null,
    updatedAt: now.toISOString(),
  });

  return { kind: "synced", nextRetryAtMs: null };
}

async function markFailedWithBackoff(
  store: OfflineStore,
  item: OutboxItem,
  userId: string,
  errorMessage: string,
  now: Date,
): Promise<{ kind: "failed"; nextRetryAtMs: number }> {
  const nextAttempt = item.attemptCount + 1;
  const delayMs = computeRetryDelayMs(item.attemptCount);
  const nextRetryAtMs = now.getTime() + delayMs;
  await store.updateOutboxItem(item.id, userId, {
    status: "failed",
    attemptCount: nextAttempt,
    nextRetryAt: new Date(nextRetryAtMs).toISOString(),
    lastError: errorMessage,
    updatedAt: now.toISOString(),
  });
  return { kind: "failed", nextRetryAtMs };
}

async function syncCreateTransaction(
  store: OfflineStore,
  transport: SyncTransport,
  item: OutboxItem,
  userId: string,
  now: Date,
): Promise<{ kind: "synced" | "failed"; nextRetryAtMs: number | null }> {
  if (!transport.findMatchingTransaction || !transport.insertTransaction) {
    return markFailedWithBackoff(
      store,
      item,
      userId,
      "Transaction sync transport is not configured.",
      now,
    );
  }

  const parsed = transactionCreateSchema.safeParse(item.payload);
  if (!parsed.success) {
    await store.updateOutboxItem(item.id, userId, {
      status: "failed",
      attemptCount: item.attemptCount + 1,
      nextRetryAt: null,
      lastError: parsed.error.issues[0]?.message ?? "Invalid transaction.",
      updatedAt: now.toISOString(),
    });
    return { kind: "failed", nextRetryAtMs: null };
  }

  const createdAfterIso = new Date(
    Date.parse(item.createdAt) - 5 * 60 * 1000,
  ).toISOString();

  const existing = await transport.findMatchingTransaction({
    workspaceId: parsed.data.workspaceId,
    userId,
    direction: parsed.data.direction,
    amount: parsed.data.amount,
    transactionDate: parsed.data.transactionDate,
    createdAfterIso,
  });
  if (existing.error) {
    return markFailedWithBackoff(store, item, userId, existing.error, now);
  }

  let savedRow = existing.data;
  if (!savedRow) {
    const inserted = await transport.insertTransaction({
      workspace_id: parsed.data.workspaceId,
      direction: parsed.data.direction,
      amount: parsed.data.amount,
      purpose: parsed.data.purpose,
      payment_method: parsed.data.paymentMethod,
      category: parsed.data.category,
      status: parsed.data.status,
      transaction_date: parsed.data.transactionDate,
      reference_number: parsed.data.referenceNumber ?? null,
      notes: parsed.data.notes ?? null,
      person_id: parsed.data.personId ?? null,
      project_id: parsed.data.projectId ?? null,
      property_id: parsed.data.propertyId ?? null,
      created_by: userId,
    });
    if (inserted.error || !inserted.data) {
      return markFailedWithBackoff(
        store,
        item,
        userId,
        inserted.error ?? "Unable to insert transaction.",
        now,
      );
    }
    savedRow = inserted.data;
  }

  const localTempId =
    typeof item.payload.localTempId === "string"
      ? item.payload.localTempId
      : null;
  if (localTempId) {
    await store.deleteCachedRecord(
      userId,
      parsed.data.workspaceId,
      "transaction",
      localTempId,
    );
  }

  const recordId = String(savedRow.id ?? "");
  if (recordId) {
    await store.upsertCachedRecords([
      {
        userId,
        workspaceId: parsed.data.workspaceId,
        entityType: "transaction",
        recordId,
        data: savedRow,
        serverUpdatedAt:
          typeof savedRow.updated_at === "string" ? savedRow.updated_at : null,
        cachedAt: now.toISOString(),
      },
    ]);
  }

  await store.updateOutboxItem(item.id, userId, {
    status: "synced",
    lastError: null,
    nextRetryAt: null,
    updatedAt: now.toISOString(),
  });
  return { kind: "synced", nextRetryAtMs: null };
}

async function syncCreatePerson(
  store: OfflineStore,
  transport: SyncTransport,
  item: OutboxItem,
  userId: string,
  now: Date,
): Promise<{ kind: "synced" | "failed"; nextRetryAtMs: number | null }> {
  if (!transport.findMatchingPerson || !transport.insertPerson) {
    return markFailedWithBackoff(
      store,
      item,
      userId,
      "Person sync transport is not configured.",
      now,
    );
  }

  const parsed = personCreateSchema.safeParse(item.payload);
  if (!parsed.success) {
    await store.updateOutboxItem(item.id, userId, {
      status: "failed",
      attemptCount: item.attemptCount + 1,
      nextRetryAt: null,
      lastError: parsed.error.issues[0]?.message ?? "Invalid person.",
      updatedAt: now.toISOString(),
    });
    return { kind: "failed", nextRetryAtMs: null };
  }

  const normalizedMobile = parsed.data.mobile
    ? normalizeMobileNumber(parsed.data.mobile)
    : null;
  const existing = await transport.findMatchingPerson({
    workspaceId: parsed.data.workspaceId,
    fullName: parsed.data.fullName,
    normalizedMobile,
  });
  if (existing.error) {
    return markFailedWithBackoff(store, item, userId, existing.error, now);
  }

  let savedRow = existing.data;
  if (!savedRow) {
    const inserted = await transport.insertPerson({
      workspace_id: parsed.data.workspaceId,
      full_name: parsed.data.fullName,
      mobile: parsed.data.mobile ?? null,
      normalized_mobile: normalizedMobile,
      email: parsed.data.email ?? null,
      roles: parsed.data.roles,
      notes: parsed.data.notes ?? null,
      created_by: userId,
    });
    if (inserted.error || !inserted.data) {
      return markFailedWithBackoff(
        store,
        item,
        userId,
        inserted.error ?? "Unable to insert person.",
        now,
      );
    }
    savedRow = inserted.data;
  }

  const localTempId =
    typeof item.payload.localTempId === "string"
      ? item.payload.localTempId
      : null;
  if (localTempId) {
    await store.deleteCachedRecord(
      userId,
      parsed.data.workspaceId,
      "person",
      localTempId,
    );
  }

  const recordId = String(savedRow.id ?? "");
  if (recordId) {
    await store.upsertCachedRecords([
      {
        userId,
        workspaceId: parsed.data.workspaceId,
        entityType: "person",
        recordId,
        data: savedRow,
        serverUpdatedAt:
          typeof savedRow.updated_at === "string" ? savedRow.updated_at : null,
        cachedAt: now.toISOString(),
      },
    ]);
  }

  await store.updateOutboxItem(item.id, userId, {
    status: "synced",
    lastError: null,
    nextRetryAt: null,
    updatedAt: now.toISOString(),
  });
  return { kind: "synced", nextRetryAtMs: null };
}

async function syncCreateLead(
  store: OfflineStore,
  transport: SyncTransport,
  item: OutboxItem,
  userId: string,
  now: Date,
): Promise<{ kind: "synced" | "failed"; nextRetryAtMs: number | null }> {
  if (!transport.findMatchingLead || !transport.insertLead) {
    return markFailedWithBackoff(
      store,
      item,
      userId,
      "Lead sync transport is not configured.",
      now,
    );
  }

  const parsed = leadCreateSchema.safeParse(item.payload);
  if (!parsed.success) {
    await store.updateOutboxItem(item.id, userId, {
      status: "failed",
      attemptCount: item.attemptCount + 1,
      nextRetryAt: null,
      lastError: parsed.error.issues[0]?.message ?? "Invalid lead.",
      updatedAt: now.toISOString(),
    });
    return { kind: "failed", nextRetryAtMs: null };
  }

  const normalizedMobile = parsed.data.mobile
    ? normalizeMobileNumber(parsed.data.mobile)
    : null;
  const existing = await transport.findMatchingLead({
    workspaceId: parsed.data.workspaceId,
    leadName: parsed.data.leadName,
    normalizedMobile,
  });
  if (existing.error) {
    return markFailedWithBackoff(store, item, userId, existing.error, now);
  }

  let savedRow = existing.data;
  if (!savedRow) {
    const inserted = await transport.insertLead({
      workspace_id: parsed.data.workspaceId,
      lead_name: parsed.data.leadName,
      mobile: parsed.data.mobile ?? null,
      normalized_mobile: normalizedMobile,
      email: parsed.data.email ?? null,
      source: parsed.data.source,
      priority: parsed.data.priority,
      stage: parsed.data.stage,
      expected_value: parsed.data.expectedValue ?? null,
      notes: parsed.data.notes ?? null,
      project_id: parsed.data.projectId ?? null,
      property_id: parsed.data.propertyId ?? null,
      created_by: userId,
    });
    if (inserted.error || !inserted.data) {
      return markFailedWithBackoff(
        store,
        item,
        userId,
        inserted.error ?? "Unable to insert lead.",
        now,
      );
    }
    savedRow = inserted.data;
  }

  const localTempId =
    typeof item.payload.localTempId === "string"
      ? item.payload.localTempId
      : null;
  if (localTempId) {
    await store.deleteCachedRecord(
      userId,
      parsed.data.workspaceId,
      "lead",
      localTempId,
    );
  }

  const recordId = String(savedRow.id ?? "");
  if (recordId) {
    await store.upsertCachedRecords([
      {
        userId,
        workspaceId: parsed.data.workspaceId,
        entityType: "lead",
        recordId,
        data: savedRow,
        serverUpdatedAt:
          typeof savedRow.updated_at === "string" ? savedRow.updated_at : null,
        cachedAt: now.toISOString(),
      },
    ]);
  }

  await store.updateOutboxItem(item.id, userId, {
    status: "synced",
    lastError: null,
    nextRetryAt: null,
    updatedAt: now.toISOString(),
  });
  return { kind: "synced", nextRetryAtMs: null };
}
