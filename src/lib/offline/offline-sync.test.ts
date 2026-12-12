import assert from "node:assert/strict";
import test from "node:test";
import { MemoryOfflineStore } from "./indexeddb-store.ts";
import {
  buildTaskDedupeKey,
  computeRetryDelayMs,
  drainOutbox,
  hasTaskStatusConflict,
  type SyncTaskRow,
  type SyncTransport,
} from "./sync-engine.ts";
import type { OutboxItem } from "./types.ts";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const WS_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WS_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function makeFakeTransport(initialTasks: SyncTaskRow[] = []): {
  transport: SyncTransport;
  tasks: SyncTaskRow[];
  insertCalls: number;
  failNext: boolean;
} {
  const state = {
    tasks: [...initialTasks],
    insertCalls: 0,
    failNext: false,
  };

  const transport: SyncTransport = {
    async findMatchingTask({ workspaceId, userId, title, dueAtIso, createdAfterIso }) {
      if (state.failNext) {
        state.failNext = false;
        return { data: null, error: "Network timeout" };
      }
      const match =
        state.tasks.find(
          (t) =>
            t.workspace_id === workspaceId &&
            t.created_by === userId &&
            t.title === title &&
            t.due_at === dueAtIso &&
            t.created_at >= createdAfterIso,
        ) ?? null;
      return { data: match, error: null };
    },
    async insertTask(row) {
      if (state.failNext) {
        state.failNext = false;
        return { data: null, error: "Network timeout" };
      }
      state.insertCalls += 1;
      const now = new Date().toISOString();
      const created: SyncTaskRow = {
        id: `srv-task-${state.insertCalls}`,
        workspace_id: row.workspace_id,
        title: row.title,
        description: row.description,
        due_at: row.due_at,
        priority: row.priority,
        status: row.status,
        completed_at: null,
        created_by: row.created_by,
        created_at: now,
        updated_at: now,
      };
      state.tasks.push(created);
      return { data: created, error: null };
    },
    async getTaskById(taskId, workspaceId) {
      const found =
        state.tasks.find(
          (t) => t.id === taskId && t.workspace_id === workspaceId,
        ) ?? null;
      return { data: found, error: null };
    },
    async updateTaskStatus({ taskId, workspaceId, status, completedAt }) {
      const idx = state.tasks.findIndex(
        (t) => t.id === taskId && t.workspace_id === workspaceId,
      );
      if (idx === -1) return { data: null, error: "Not found" };
      const updated: SyncTaskRow = {
        ...state.tasks[idx],
        status,
        completed_at: completedAt,
        updated_at: new Date().toISOString(),
      };
      state.tasks[idx] = updated;
      return { data: updated, error: null };
    },
  };

  return {
    transport,
    get tasks() {
      return state.tasks;
    },
    get insertCalls() {
      return state.insertCalls;
    },
    set failNext(v: boolean) {
      state.failNext = v;
    },
    get failNext() {
      return state.failNext;
    },
  };
}

test("OfflineStore isolates cached records and outbox by userId and workspaceId", async () => {
  const store = new MemoryOfflineStore();
  await store.init();

  await store.upsertCachedRecords([
    {
      userId: USER_A,
      workspaceId: WS_1,
      entityType: "task",
      recordId: "t1",
      data: { title: "User A WS1" },
      serverUpdatedAt: null,
      cachedAt: "2026-12-12T08:00:00.000Z",
    },
    {
      userId: USER_A,
      workspaceId: WS_2,
      entityType: "task",
      recordId: "t2",
      data: { title: "User A WS2" },
      serverUpdatedAt: null,
      cachedAt: "2026-12-12T08:00:00.000Z",
    },
    {
      userId: USER_B,
      workspaceId: WS_1,
      entityType: "task",
      recordId: "t3",
      data: { title: "User B WS1" },
      serverUpdatedAt: null,
      cachedAt: "2026-12-12T08:00:00.000Z",
    },
  ]);

  const aWs1 = await store.getCachedRecords(USER_A, WS_1, "task");
  assert.equal(aWs1.length, 1);
  assert.equal(aWs1[0].recordId, "t1");

  const bWs1 = await store.getCachedRecords(USER_B, WS_1, "task");
  assert.equal(bWs1.length, 1);
  assert.equal(bWs1[0].recordId, "t3");

  await store.clearUserCache(USER_A);
  assert.equal((await store.getCachedRecords(USER_A, WS_1, "task")).length, 0);
  assert.equal((await store.getCachedRecords(USER_B, WS_1, "task")).length, 1);
});

test("Offline task creation queues while offline, syncs on reconnect, and prevents duplicates on retry", async () => {
  const store = new MemoryOfflineStore();
  await store.init();
  const fake = makeFakeTransport();
  const createdAt = "2026-12-12T08:30:00.000Z";

  const item: OutboxItem = {
    id: "outbox-1",
    userId: USER_A,
    workspaceId: WS_1,
    entityType: "task",
    operation: "create_task",
    payload: {
      workspaceId: WS_1,
      title: "Inspect site boundary",
      description: "Offline created",
      priority: "high",
      status: "pending",
      localTempId: "local-temp-1",
    },
    clientDedupeKey: buildTaskDedupeKey({
      workspaceId: WS_1,
      title: "Inspect site boundary",
      dueAt: null,
      createdAtIso: createdAt,
    }),
    baseUpdatedAt: null,
    status: "pending",
    attemptCount: 0,
    nextRetryAt: null,
    lastError: null,
    serverConflictData: null,
    createdAt,
    updatedAt: createdAt,
  };

  await store.enqueueOutbox(item);

  // Offline: nothing drained, remains pending
  const offlineRes = await drainOutbox({
    store,
    transport: fake.transport,
    userId: USER_A,
    isOnline: false,
  });
  assert.equal(offlineRes.processed, 0);
  assert.equal((await store.listOutbox(USER_A, WS_1, ["pending"])).length, 1);

  // Simulate transient network failure on first reconnect attempt
  fake.failNext = true;
  const t1 = new Date("2026-12-12T08:31:00.000Z");
  const failRes = await drainOutbox({
    store,
    transport: fake.transport,
    userId: USER_A,
    isOnline: true,
    now: t1,
  });
  assert.equal(failRes.failed, 1);
  assert.equal(failRes.nextRetryDelaySeconds, 5);

  // Before backoff expires, drain skips it
  const earlyRes = await drainOutbox({
    store,
    transport: fake.transport,
    userId: USER_A,
    isOnline: true,
    now: new Date("2026-12-12T08:31:02.000Z"),
  });
  assert.equal(earlyRes.processed, 0);
  assert.equal(earlyRes.skipped, 1);

  // After backoff expires, drain syncs it once
  const okRes = await drainOutbox({
    store,
    transport: fake.transport,
    userId: USER_A,
    isOnline: true,
    now: new Date("2026-12-12T08:31:06.000Z"),
  });
  assert.equal(okRes.synced, 1);
  assert.equal(fake.insertCalls, 1);

  // Even if another duplicate outbox item with same task is replayed, findMatchingTask prevents duplicate insert
  await store.enqueueOutbox({
    ...item,
    id: "outbox-duplicate",
    createdAt: "2026-12-12T08:31:10.000Z",
  });
  const dupRes = await drainOutbox({
    store,
    transport: fake.transport,
    userId: USER_A,
    isOnline: true,
    now: new Date("2026-12-12T08:31:12.000Z"),
  });
  assert.equal(dupRes.synced, 1);
  assert.equal(fake.insertCalls, 1);
});

test("Conflict detection prevents silently overwriting newer server task edits", async () => {
  const store = new MemoryOfflineStore();
  await store.init();

  const serverTask: SyncTaskRow = {
    id: "task-99",
    workspace_id: WS_1,
    title: "Verify deed",
    description: null,
    due_at: null,
    priority: "medium",
    status: "completed",
    completed_at: "2026-12-12T08:25:00.000Z",
    created_by: USER_A,
    created_at: "2026-12-12T08:00:00.000Z",
    updated_at: "2026-12-12T08:25:00.000Z",
  };
  const fake = makeFakeTransport([serverTask]);

  assert.equal(
    hasTaskStatusConflict({
      serverRow: serverTask,
      baseUpdatedAt: "2026-12-12T08:10:00.000Z",
      targetStatus: "in_progress",
    }),
    true,
  );

  await store.enqueueOutbox({
    id: "outbox-conflict",
    userId: USER_A,
    workspaceId: WS_1,
    entityType: "task",
    operation: "update_task_status",
    payload: { taskId: "task-99", status: "in_progress" },
    clientDedupeKey: "status:task-99",
    baseUpdatedAt: "2026-12-12T08:10:00.000Z",
    status: "pending",
    attemptCount: 0,
    nextRetryAt: null,
    lastError: null,
    serverConflictData: null,
    createdAt: "2026-12-12T08:20:00.000Z",
    updatedAt: "2026-12-12T08:20:00.000Z",
  });

  const res = await drainOutbox({
    store,
    transport: fake.transport,
    userId: USER_A,
    isOnline: true,
    now: new Date("2026-12-12T08:30:00.000Z"),
  });

  assert.equal(res.conflicts, 1);
  assert.equal(res.synced, 0);
  // Server record remains untouched ("completed")
  assert.equal(fake.tasks[0].status, "completed");

  const conflicted = await store.listOutbox(USER_A, WS_1, ["conflict"]);
  assert.equal(conflicted.length, 1);
  assert.equal(conflicted[0].serverConflictData?.status, "completed");
});

test("computeRetryDelayMs uses bounded exponential backoff", () => {
  assert.equal(computeRetryDelayMs(0), 5000);
  assert.equal(computeRetryDelayMs(1), 10000);
  assert.equal(computeRetryDelayMs(2), 20000);
  assert.equal(computeRetryDelayMs(10), 30 * 60 * 1000);
});

test("Phase 4 outbox syncs create_transaction, create_person, and create_lead with duplicate prevention", async () => {
  const store = new MemoryOfflineStore();
  await store.init();
  const fake = makeFakeTransport();
  let txInserts = 0;
  let personInserts = 0;
  let leadInserts = 0;

  const fullTransport: SyncTransport = {
    ...fake.transport,
    async findMatchingTransaction() {
      return { data: null, error: null };
    },
    async insertTransaction(row) {
      txInserts += 1;
      return {
        data: { id: `tx-${txInserts}`, ...row, updated_at: "2026-12-12T09:00:00.000Z" },
        error: null,
      };
    },
    async findMatchingPerson() {
      return { data: null, error: null };
    },
    async insertPerson(row) {
      personInserts += 1;
      return {
        data: { id: `person-${personInserts}`, ...row, updated_at: "2026-12-12T09:00:00.000Z" },
        error: null,
      };
    },
    async findMatchingLead() {
      return { data: null, error: null };
    },
    async insertLead(row) {
      leadInserts += 1;
      return {
        data: { id: `lead-${leadInserts}`, ...row, updated_at: "2026-12-12T09:00:00.000Z" },
        error: null,
      };
    },
  };

  const nowIso = "2026-12-12T09:00:00.000Z";
  await store.enqueueOutbox({
    id: "outbox-tx",
    userId: USER_A,
    workspaceId: WS_1,
    entityType: "transaction",
    operation: "create_transaction",
    payload: {
      workspaceId: WS_1,
      direction: "out",
      amount: 1500,
      purpose: "Printer paper and supplies",
      paymentMethod: "cash",
      category: "Office Supplies",
      status: "recorded",
      transactionDate: "2026-12-12",
    },
    clientDedupeKey: "tx:1",
    baseUpdatedAt: null,
    status: "pending",
    attemptCount: 0,
    nextRetryAt: null,
    lastError: null,
    serverConflictData: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  await store.enqueueOutbox({
    id: "outbox-person",
    userId: USER_A,
    workspaceId: WS_1,
    entityType: "person",
    operation: "create_person",
    payload: {
      workspaceId: WS_1,
      fullName: "Ravi Sharma",
      mobile: "9876543210",
      roles: ["customer"],
    },
    clientDedupeKey: "person:1",
    baseUpdatedAt: null,
    status: "pending",
    attemptCount: 0,
    nextRetryAt: null,
    lastError: null,
    serverConflictData: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  await store.enqueueOutbox({
    id: "outbox-lead",
    userId: USER_A,
    workspaceId: WS_1,
    entityType: "lead",
    operation: "create_lead",
    payload: {
      workspaceId: WS_1,
      leadName: "Plot Inquiry",
      mobile: "9876543210",
      source: "walk_in",
      priority: "warm",
      stage: "new",
    },
    clientDedupeKey: "lead:1",
    baseUpdatedAt: null,
    status: "pending",
    attemptCount: 0,
    nextRetryAt: null,
    lastError: null,
    serverConflictData: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  const res = await drainOutbox({
    store,
    transport: fullTransport,
    userId: USER_A,
    isOnline: true,
    now: new Date(nowIso),
  });
  assert.equal(res.synced, 3);
  assert.equal(txInserts, 1);
  assert.equal(personInserts, 1);
  assert.equal(leadInserts, 1);
});

test("Mobile login workspace query uses workspaces(id, name, type) and never requests workspaces.kind", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const mobileSrc = fs.readFileSync(
    path.join(process.cwd(), "src/mobile/main.tsx"),
    "utf8",
  );
  assert.match(mobileSrc, /workspaces\(id,\s*name,\s*type\)/);
  assert.doesNotMatch(mobileSrc, /workspaces\([^)]*\bkind\b[^)]*\)/);
  assert.doesNotMatch(mobileSrc, /workspaces\.kind/);
});

test("capacitor.config.ts uses local webDir bundle, com.quickaxis.bizflo, and no remote server.url", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const cfg = fs.readFileSync(
    path.join(process.cwd(), "capacitor.config.ts"),
    "utf8",
  );
  assert.match(cfg, /appId:\s*"com\.quickaxis\.bizflo"/);
  assert.match(cfg, /webDir:\s*"mobile-dist"/);
  assert.doesNotMatch(cfg, /\burl\s*:/);
});

test("Independent mobile frontend never redirects WebView to remote Next.js website", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const mobileSrc = fs.readFileSync(
    path.join(process.cwd(), "src/mobile/main.tsx"),
    "utf8",
  );
  assert.doesNotMatch(mobileSrc, /window\.location\.replace/);
  assert.match(mobileSrc, /BizFlowMobileApp/);
  assert.match(mobileSrc, /AppShell/);
  assert.match(mobileSrc, /OverviewDashboard/);
});

test("fetchCloudWorkspaceSnapshot uses verified columns, skips deleted_at on non-soft-delete tables, and surfaces query errors", async () => {
  const { fetchCloudWorkspaceSnapshot } = await import(
    "../../mobile/cloud-client.ts"
  );

  const calls: Array<{
    table: string;
    selectCols: string;
    usedDeletedAtNull: boolean;
  }> = [];

  const mockSupabase = {
    from(table: string) {
      let selectCols = "";
      let usedDeletedAtNull = false;
      const chain = {
        select(cols: string) {
          selectCols = cols;
          return chain;
        },
        in() {
          return chain;
        },
        is(col: string, val: unknown) {
          if (col === "deleted_at" && val === null) {
            usedDeletedAtNull = true;
          }
          return chain;
        },
        neq() {
          return chain;
        },
        order() {
          return chain;
        },
        limit() {
          calls.push({ table, selectCols, usedDeletedAtNull });
          if (table === "leads") {
            return Promise.resolve({
              data: null,
              error: { message: "permission denied for table leads" },
            });
          }
          if (table === "transactions") {
            return Promise.resolve({
              data: [
                {
                  id: "tx-1",
                  workspace_id: WS_1,
                  direction: "in",
                  amount: 12500,
                  transaction_date: "2026-12-01",
                  purpose: "Client invoice",
                  category: "Sales",
                  payment_method: "upi",
                  status: "completed",
                },
              ],
              error: null,
            });
          }
          return Promise.resolve({ data: [], error: null });
        },
      };
      return chain;
    },
  } as unknown as Parameters<typeof fetchCloudWorkspaceSnapshot>[0];

  const snapshot = await fetchCloudWorkspaceSnapshot(mockSupabase, [WS_1]);

  assert.equal(snapshot.transactions.length, 1);
  assert.equal(snapshot.transactions[0]?.amount, 12500);
  assert.deepEqual(snapshot.errors, [
    "Leads: permission denied for table leads",
  ]);

  const byTable = new Map(calls.map((c) => [c.table, c]));
  assert.equal(byTable.get("transactions")?.usedDeletedAtNull, true);
  assert.equal(byTable.get("document_metadata")?.usedDeletedAtNull, true);
  assert.equal(byTable.get("properties")?.usedDeletedAtNull, true);

  for (const table of ["tasks", "people", "leads", "projects", "budgets"]) {
    assert.equal(
      byTable.get(table)?.usedDeletedAtNull,
      false,
      `${table} must not filter by deleted_at`,
    );
  }
  assert.match(byTable.get("transactions")?.selectCols ?? "", /\bamount\b/);
  assert.doesNotMatch(
    byTable.get("transactions")?.selectCols ?? "",
    /amount_paise/,
  );
  assert.match(byTable.get("leads")?.selectCols ?? "", /\bexpected_value\b/);
});

test("buildSixMonthBuckets aggregates Money In and Money Out and excludes cancelled rows", async () => {
  const { buildSixMonthBuckets } = await import(
    "../../mobile/cloud-client.ts"
  );
  const buckets = buildSixMonthBuckets(
    [
      {
        id: "1",
        workspace_id: WS_1,
        direction: "in",
        amount: 50000,
        transaction_date: "2026-12-05",
        purpose: "Retainer",
        category: "Sales",
        payment_method: "bank",
        status: "completed",
      },
      {
        id: "2",
        workspace_id: WS_1,
        direction: "out",
        amount: 12000,
        transaction_date: "2026-12-06",
        purpose: "Hosting",
        category: "Ops",
        payment_method: "upi",
        status: "completed",
      },
      {
        id: "3",
        workspace_id: WS_1,
        direction: "in",
        amount: 99999,
        transaction_date: "2026-12-07",
        purpose: "Cancelled invoice",
        category: "Sales",
        payment_method: "upi",
        status: "cancelled",
      },
    ],
    new Date(2026, 11, 10),
  );

  assert.equal(buckets.length, 6);
  const dec = buckets.find((b) => b.key === "2026-12");
  assert.ok(dec);
  assert.equal(dec.inAmount, 50000);
  assert.equal(dec.outAmount, 12000);
});

test("drainOutbox + supabase-transport writes amount (not amount_paise) and expected_value (not expected_value_paise)", async () => {
  const { createSupabaseSyncTransport } = await import("./supabase-transport.ts");
  const insertedPayloads: Array<{ table: string; row: Record<string, unknown> }> =
    [];

  const mockSupabase = {
    from(table: string) {
      return {
        insert(row: Record<string, unknown>) {
          insertedPayloads.push({ table, row });
          return {
            select() {
              return {
                single() {
                  return Promise.resolve({
                    data: { id: `${table}-new`, ...row },
                    error: null,
                  });
                },
              };
            },
          };
        },
        select() {
          const q = {
            eq() {
              return q;
            },
            is() {
              return q;
            },
            gte() {
              return q;
            },
            limit() {
              return q;
            },
            then(
              resolve: (v: { data: unknown[]; error: null }) => unknown,
              reject?: (err: unknown) => unknown,
            ) {
              return Promise.resolve({ data: [], error: null }).then(
                resolve,
                reject,
              );
            },
          };
          return q;
        },
      };
    },
  } as unknown as Parameters<typeof createSupabaseSyncTransport>[0];

  const store = new MemoryOfflineStore();
  const nowIso = "2026-12-10T10:00:00.000Z";
  await store.enqueueOutbox({
    id: "outbox-tx-schema",
    userId: USER_A,
    workspaceId: WS_1,
    entityType: "transaction",
    operation: "create_transaction",
    payload: {
      workspaceId: WS_1,
      direction: "in",
      amount: 25000,
      transactionDate: "2026-12-10",
      purpose: "Booking",
      category: "Sales",
      paymentMethod: "upi",
    },
    clientDedupeKey: "tx:schema:1",
    baseUpdatedAt: null,
    status: "pending",
    attemptCount: 0,
    nextRetryAt: null,
    lastError: null,
    serverConflictData: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  await store.enqueueOutbox({
    id: "outbox-lead-schema",
    userId: USER_A,
    workspaceId: WS_1,
    entityType: "lead",
    operation: "create_lead",
    payload: {
      workspaceId: WS_1,
      leadName: "Anita",
      mobile: "9999999999",
      source: "walk_in",
      priority: "hot",
      stage: "new",
      expectedValue: 450000,
    },
    clientDedupeKey: "lead:schema:1",
    baseUpdatedAt: null,
    status: "pending",
    attemptCount: 0,
    nextRetryAt: null,
    lastError: null,
    serverConflictData: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  const transport = createSupabaseSyncTransport(mockSupabase);
  const res = await drainOutbox({
    store,
    transport,
    userId: USER_A,
    isOnline: true,
    now: new Date(nowIso),
  });
  assert.equal(res.synced, 2);

  const txInsert = insertedPayloads.find((p) => p.table === "transactions");
  const leadInsert = insertedPayloads.find((p) => p.table === "leads");
  assert.equal(txInsert?.row.amount, 25000);
  assert.equal("amount_paise" in (txInsert?.row ?? {}), false);
  assert.equal(leadInsert?.row.expected_value, 450000);
  assert.equal("expected_value_paise" in (leadInsert?.row ?? {}), false);
});

test("mobile routing shims safely handle undefined/null hrefs and update route state", async () => {
  const { resolveLinkHref, navigateMobile, getMobileHref, useParams } =
    await import("../../mobile/shims/next-navigation.ts");

  assert.equal(resolveLinkHref(undefined), "/");
  assert.equal(resolveLinkHref(null), "/");
  assert.equal(resolveLinkHref(""), "/");
  assert.equal(resolveLinkHref("/money?tab=in"), "/money?tab=in");
  assert.equal(
    resolveLinkHref({ pathname: "/leads", query: { stage: "new" } }),
    "/leads?stage=new",
  );
  assert.equal(resolveLinkHref({}), "/");
  assert.deepEqual(useParams(), {});

  navigateMobile("/money");
  assert.equal(getMobileHref(), "/money");
  navigateMobile("/");
  assert.equal(getMobileHref(), "/");
});

test("no mobile query or action references nonexistent document_metadata.storage_path", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const cloudDataSrc = fs.readFileSync(
    path.join(process.cwd(), "src/mobile/cloud-data.ts"),
    "utf8",
  );
  const mobileActionsSrc = fs.readFileSync(
    path.join(process.cwd(), "src/mobile/shims/actions/business-actions.ts"),
    "utf8",
  );
  assert.doesNotMatch(cloudDataSrc, /storage_path/);
  assert.doesNotMatch(mobileActionsSrc, /storage_path/);
  assert.match(mobileActionsSrc, /r2_object_key/);
});

test("fetchHydratedMobileData isolates Documents failure, preserves other module data, and clears error on retry", async () => {
  const { fetchHydratedMobileData } = await import(
    "../../mobile/cloud-data.ts"
  );

  let failDocuments = true;
  const mockSupabase = {
    from(table: string) {
      const q = {
        select() {
          return q;
        },
        in() {
          return q;
        },
        eq() {
          return q;
        },
        is() {
          return q;
        },
        neq() {
          return q;
        },
        order() {
          return q;
        },
        limit() {
          if (table === "document_metadata") {
            if (failDocuments) {
              return Promise.resolve({
                data: null,
                error: { message: "temporary documents error" },
              });
            }
            return Promise.resolve({
              data: [
                {
                  id: "doc-1",
                  workspace_id: WS_1,
                  title: "Invoice PDF",
                  file_name: "invoice.pdf",
                  r2_object_key: `workspaces/${WS_1}/invoice.pdf`,
                  storage_provider: "r2",
                  storage_object_key: `workspaces/${WS_1}/invoice.pdf`,
                  mime_type: "application/pdf",
                  file_size_bytes: 1024,
                  category: "invoices",
                  created_at: "2026-12-10T00:00:00Z",
                },
              ],
              error: null,
            });
          }
          if (table === "transactions") {
            return Promise.resolve({
              data: [
                {
                  id: "tx-ok",
                  workspace_id: WS_1,
                  direction: "in",
                  amount: 15000,
                  currency: "INR",
                  transaction_date: "2026-12-10",
                  purpose: "Retainer",
                  category: "Sales",
                  payment_method: "upi",
                  status: "recorded",
                  created_at: "2026-12-10T00:00:00Z",
                },
              ],
              error: null,
            });
          }
          if (table === "leads") {
            return Promise.resolve({
              data: [
                {
                  id: "lead-ok",
                  workspace_id: WS_1,
                  lead_name: "Ravi Sharma",
                  priority: "hot",
                  stage: "new",
                  created_at: "2026-12-10T00:00:00Z",
                },
              ],
              error: null,
            });
          }
          return Promise.resolve({ data: [], error: null });
        },
      };
      return q;
    },
  } as unknown as Parameters<typeof fetchHydratedMobileData>[0];

  const workspaces = [
    {
      id: WS_1,
      name: "Quick Axis",
      shortLabel: "QA",
      kind: "company" as const,
      industryOrSubtitle: "Company",
      accentHex: "#4f46e5",
      currency: "INR" as const,
    },
  ];

  const first = await fetchHydratedMobileData(
    mockSupabase,
    USER_A,
    workspaces,
    [WS_1],
  );

  assert.equal(
    first.moduleErrors.documents,
    "Documents: temporary documents error",
  );
  assert.equal(first.moduleErrors.transactions, undefined);
  assert.equal(first.moduleErrors.leads, undefined);
  assert.equal(first.moduleErrors.people, undefined);
  assert.equal(first.transactions.length, 1);
  assert.equal(first.leads.length, 1);
  assert.equal(first.documents.length, 0);

  failDocuments = false;
  const retry = await fetchHydratedMobileData(
    mockSupabase,
    USER_A,
    workspaces,
    [WS_1],
  );

  assert.equal(retry.moduleErrors.documents, undefined);
  assert.equal(retry.documents.length, 1);
  assert.equal(
    retry.documents[0]?.r2ObjectKey,
    `workspaces/${WS_1}/invoice.pdf`,
  );
});

test("resolveMobileApiUrl rewrites relative and localhost /api/* paths to cloud API base URL", async () => {
  const { resolveMobileApiUrl } = await import("../../mobile/api-bridge.ts");
  const base = "https://bgms-pearl.vercel.app";

  assert.equal(
    resolveMobileApiUrl("/api/money/scan-jobs", base),
    "https://bgms-pearl.vercel.app/api/money/scan-jobs",
  );
  assert.equal(
    resolveMobileApiUrl(
      "https://localhost/api/money/reporting?seriesOnly=1&months=6",
      base,
    ),
    "https://bgms-pearl.vercel.app/api/money/reporting?seriesOnly=1&months=6",
  );
  assert.equal(
    resolveMobileApiUrl("/api/leads/capture-jobs", base),
    "https://bgms-pearl.vercel.app/api/leads/capture-jobs",
  );
  assert.equal(
    resolveMobileApiUrl("https://putvhowtkzsiunazkseh.supabase.co/rest/v1/leads", base),
    null,
  );
});
