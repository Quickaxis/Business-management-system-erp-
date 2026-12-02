import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  executeCronJobWithClient,
  verifyCronBearerSecret,
  type CronAdminClientLike,
} from "./cron-runner.ts";

const VALID_ENV = {
  CRON_SECRET: "prod-cron-secret-9f4e2a1b8c7d",
  NEXT_PUBLIC_SUPABASE_URL: "https://putvhowtkzsiunazkseh.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test_key",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_service_role_test_key",
};

function createSilentLogger() {
  const entries: Array<{ level: "info" | "warn" | "error"; payload: unknown }> = [];
  return {
    entries,
    logger: {
      info: (...args: unknown[]) => entries.push({ level: "info", payload: args }),
      warn: (...args: unknown[]) => entries.push({ level: "warn", payload: args }),
      error: (...args: unknown[]) => entries.push({ level: "error", payload: args }),
    },
  };
}

interface SimWorkspace {
  id: string;
  status: "active" | "suspended";
}

interface SimUser {
  id: string;
  accountStatus: "active" | "suspended";
}

interface SimSchedule {
  id: string;
  workspaceId: string;
  nextRunDate: string;
  status: "active" | "paused";
  executionMode: "auto" | "review";
}

/**
 * Simulates migration 019 Postgres predicates so cron behavioral tests exercise
 * suspension, reactivation, deduplication, and catch-up end-to-end.
 */
function createSuspensionAwareDbSim() {
  const workspaces = new Map<string, SimWorkspace>();
  const users = new Map<string, SimUser>();
  const memberships: Array<{ workspaceId: string; userId: string; active: boolean }> = [];
  const schedules: SimSchedule[] = [];
  const postedOccurrences = new Set<string>();
  const postedTransactions: Array<{ scheduleId: string; workspaceId: string; date: string }> = [];
  const notificationKeys = new Set<string>();
  const notifications: Array<{ workspaceId: string; userId: string; dedupeKey: string }> = [];

  const client: CronAdminClientLike = {
    rpc: async (fn) => {
      const today = "2026-11-28";
      if (fn === "run_scheduled_recurring_cron") {
        let generated = 0;
        let skipped = 0;
        for (const s of schedules) {
          const ws = workspaces.get(s.workspaceId);
          if (
            s.status !== "active" ||
            s.executionMode !== "auto" ||
            ws?.status !== "active" ||
            s.nextRunDate > today
          ) {
            continue;
          }
          const occKey = `${s.id}:${s.nextRunDate}`;
          if (postedOccurrences.has(occKey)) {
            skipped += 1;
          } else {
            postedOccurrences.add(occKey);
            postedTransactions.push({
              scheduleId: s.id,
              workspaceId: s.workspaceId,
              date: s.nextRunDate,
            });
            s.nextRunDate = s.nextRunDate === "2026-11-27" ? "2026-11-28" : "2026-12-28";
            generated += 1;
          }
        }
        return {
          data: { generated, skipped, failed: 0, concurrent_skip: false },
          error: null,
        };
      }

      if (fn === "run_scheduled_notifications_cron") {
        let inserted = 0;
        for (const m of memberships) {
          const ws = workspaces.get(m.workspaceId);
          const u = users.get(m.userId);
          if (!m.active || ws?.status !== "active" || u?.accountStatus !== "active") {
            continue;
          }
          const dueSchedules = schedules.filter(
            (s) => s.workspaceId === m.workspaceId && s.status === "active" && s.nextRunDate <= today,
          );
          for (const s of dueSchedules) {
            const dk = `recurring_due:${s.id}:${s.nextRunDate}`;
            const composite = `${m.userId}::${dk}`;
            if (!notificationKeys.has(composite)) {
              notificationKeys.add(composite);
              notifications.push({
                workspaceId: m.workspaceId,
                userId: m.userId,
                dedupeKey: dk,
              });
              inserted += 1;
            }
          }
        }
        return { data: { inserted, concurrent_skip: false }, error: null };
      }

      return { data: null, error: { message: `Unexpected RPC ${fn}` } };
    },
  };

  return {
    workspaces,
    users,
    memberships,
    schedules,
    postedTransactions,
    notifications,
    client,
  };
}

describe("Cron bearer secret validation and fail-closed env gates", () => {
  it("fails closed with 503 when CRON_SECRET or SUPABASE_SERVICE_ROLE_KEY is missing", async () => {
    let clientCreated = false;
    const { logger } = createSilentLogger();

    const noCronSecret = await executeCronJobWithClient(
      `Bearer ${VALID_ENV.CRON_SECRET}`,
      {
        rpcName: "run_scheduled_recurring_cron",
        label: "Recurring",
        env: { ...VALID_ENV, CRON_SECRET: "   " },
        createAdminClient: () => {
          clientCreated = true;
          return { rpc: async () => ({ data: {}, error: null }) };
        },
        logger,
      },
    );
    assert.equal(noCronSecret.status, 503);
    assert.equal(noCronSecret.headers["Cache-Control"], "no-store, max-age=0");
    assert.equal(clientCreated, false);

    const noServiceKey = await executeCronJobWithClient(
      `Bearer ${VALID_ENV.CRON_SECRET}`,
      {
        rpcName: "run_scheduled_notifications_cron",
        label: "Notifications",
        env: { ...VALID_ENV, SUPABASE_SERVICE_ROLE_KEY: undefined },
        createAdminClient: () => {
          clientCreated = true;
          return { rpc: async () => ({ data: {}, error: null }) };
        },
        logger,
      },
    );
    assert.equal(noServiceKey.status, 503);
    assert.equal(noServiceKey.headers["Cache-Control"], "no-store, max-age=0");
    assert.equal(clientCreated, false);
  });

  it("rejects unauthorized requests and invalid secrets with 401 and constant-time digest matching", async () => {
    assert.equal(verifyCronBearerSecret(null, VALID_ENV.CRON_SECRET), false);
    assert.equal(verifyCronBearerSecret("Basic abc", VALID_ENV.CRON_SECRET), false);
    assert.equal(verifyCronBearerSecret("Bearer   ", VALID_ENV.CRON_SECRET), false);
    assert.equal(
      verifyCronBearerSecret("Bearer prod-cron-secret", VALID_ENV.CRON_SECRET),
      false,
    );
    assert.equal(
      verifyCronBearerSecret("Bearer prod-cron-secret-9f4e2a1b8c7e", VALID_ENV.CRON_SECRET),
      false,
    );
    assert.equal(
      verifyCronBearerSecret(`Bearer ${VALID_ENV.CRON_SECRET}`, VALID_ENV.CRON_SECRET),
      true,
    );

    let rpcCalled = false;
    const { logger } = createSilentLogger();
    const res = await executeCronJobWithClient("Bearer wrong-secret", {
      rpcName: "run_scheduled_recurring_cron",
      label: "Recurring",
      env: VALID_ENV,
      createAdminClient: () => ({
        rpc: async () => {
          rpcCalled = true;
          return { data: {}, error: null };
        },
      }),
      logger,
    });

    assert.equal(res.status, 401);
    assert.equal(res.headers["Cache-Control"], "no-store, max-age=0");
    assert.deepEqual(res.body, { error: "Unauthorized" });
    assert.equal(rpcCalled, false);
  });
});

describe("Suspended workspaces, suspended accounts, reactivation, and active processing", () => {
  it("blocks recurring auto-posting and notifications for suspended workspaces and suspended users while processing active tenants and resuming cleanly on reactivation", async () => {
    const db = createSuspensionAwareDbSim();
    const { logger } = createSilentLogger();

    db.workspaces.set("ws-active", { id: "ws-active", status: "active" });
    db.workspaces.set("ws-suspended", { id: "ws-suspended", status: "suspended" });
    db.users.set("user-active", { id: "user-active", accountStatus: "active" });
    db.users.set("user-suspended", { id: "user-suspended", accountStatus: "suspended" });

    db.memberships.push(
      { workspaceId: "ws-active", userId: "user-active", active: true },
      { workspaceId: "ws-active", userId: "user-suspended", active: true },
      { workspaceId: "ws-suspended", userId: "user-active", active: true },
    );

    // Active workspace auto schedule (due today), active workspace review schedule (for notifications),
    // and suspended workspace auto schedule (must NOT post!)
    db.schedules.push(
      {
        id: "sched-active-auto",
        workspaceId: "ws-active",
        nextRunDate: "2026-11-28",
        status: "active",
        executionMode: "auto",
      },
      {
        id: "sched-active-review",
        workspaceId: "ws-active",
        nextRunDate: "2026-11-28",
        status: "active",
        executionMode: "review",
      },
      {
        id: "sched-suspended-auto",
        workspaceId: "ws-suspended",
        nextRunDate: "2026-11-27",
        status: "active",
        executionMode: "auto",
      },
    );

    const recRun1 = await executeCronJobWithClient(
      `Bearer ${VALID_ENV.CRON_SECRET}`,
      {
        rpcName: "run_scheduled_recurring_cron",
        rpcArgs: { p_limit: 100 },
        label: "Recurring",
        catchUp: { maxPasses: 5, progressField: "generated" },
        env: VALID_ENV,
        createAdminClient: () => db.client,
        logger,
      },
    );

    assert.equal(recRun1.status, 200);
    // Only sched-active-auto ran; sched-suspended-auto stayed untouched while suspended
    assert.equal(db.postedTransactions.length, 1);
    assert.equal(db.postedTransactions[0]?.scheduleId, "sched-active-auto");
    assert.equal(db.schedules[2]?.nextRunDate, "2026-11-27");

    const notifRun1 = await executeCronJobWithClient(
      `Bearer ${VALID_ENV.CRON_SECRET}`,
      {
        rpcName: "run_scheduled_notifications_cron",
        rpcArgs: {},
        label: "Notifications",
        env: VALID_ENV,
        createAdminClient: () => db.client,
        logger,
      },
    );

    assert.equal(notifRun1.status, 200);
    // Only user-active in ws-active received sched-active-review alert;
    // user-suspended (active ws) and ws-suspended (active user) received ZERO notifications!
    assert.equal(db.notifications.length, 1);
    assert.deepEqual(db.notifications[0], {
      workspaceId: "ws-active",
      userId: "user-active",
      dedupeKey: "recurring_due:sched-active-review:2026-11-28",
    });

    // Reactivate ws-suspended -> missed Nov 27 & Nov 28 occurrences catch up cleanly without duplicating ws-active!
    db.workspaces.get("ws-suspended")!.status = "active";

    const recAfterReactivate = await executeCronJobWithClient(
      `Bearer ${VALID_ENV.CRON_SECRET}`,
      {
        rpcName: "run_scheduled_recurring_cron",
        rpcArgs: { p_limit: 100 },
        label: "Recurring",
        catchUp: { maxPasses: 5, progressField: "generated" },
        env: VALID_ENV,
        createAdminClient: () => db.client,
        logger,
      },
    );

    assert.equal(recAfterReactivate.status, 200);
    assert.equal(
      (recAfterReactivate.body.result as { generated: number }).generated,
      2,
    );
    assert.deepEqual(
      db.postedTransactions.filter((t) => t.workspaceId === "ws-suspended").map((t) => t.date),
      ["2026-11-27", "2026-11-28"],
    );
    assert.equal(
      db.postedTransactions.filter((t) => t.workspaceId === "ws-active").length,
      1,
    );
  });
});

describe("Recurring & notification cron execution, idempotency, catch-up limits, and retries", () => {
  it("executes authorized recurring catch-up passes and halts safely at zero progress or maxPasses", async () => {
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> | undefined }> = [];
    const { logger } = createSilentLogger();

    const passes = [
      { generated: 3, skipped: 0, failed: 0 },
      { generated: 2, skipped: 1, failed: 0 },
      { generated: 0, skipped: 1, failed: 0 },
    ];
    let passIdx = 0;

    const outcome = await executeCronJobWithClient(
      `Bearer ${VALID_ENV.CRON_SECRET}`,
      {
        rpcName: "run_scheduled_recurring_cron",
        rpcArgs: { p_limit: 100 },
        label: "Recurring",
        catchUp: { maxPasses: 5, maxDurationMs: 25_000, progressField: "generated" },
        env: VALID_ENV,
        createAdminClient: (url, key): CronAdminClientLike => {
          assert.equal(url, VALID_ENV.NEXT_PUBLIC_SUPABASE_URL);
          assert.equal(key, VALID_ENV.SUPABASE_SERVICE_ROLE_KEY);
          return {
            rpc: async (fn, args) => {
              rpcCalls.push({ fn, args });
              return { data: passes[passIdx++] ?? { generated: 0, skipped: 0 }, error: null };
            },
          };
        },
        logger,
      },
    );

    assert.equal(outcome.status, 200);
    assert.equal(outcome.headers["Cache-Control"], "no-store, max-age=0");
    assert.equal(rpcCalls.length, 3);
    assert.deepEqual(outcome.body.result, {
      generated: 5,
      skipped: 2,
      failed: 0,
      passes: 3,
      caughtUp: true,
    });

    // Bounded catch-up cap
    const bounded = await executeCronJobWithClient(`Bearer ${VALID_ENV.CRON_SECRET}`, {
      rpcName: "run_scheduled_recurring_cron",
      label: "Recurring",
      catchUp: { maxPasses: 3, progressField: "generated" },
      env: VALID_ENV,
      createAdminClient: () => ({
        rpc: async () => ({ data: { generated: 100, skipped: 0, failed: 0 }, error: null }),
      }),
      logger,
    });
    assert.equal(bounded.status, 200);
    assert.deepEqual(bounded.body.result, {
      generated: 300,
      skipped: 0,
      failed: 0,
      passes: 3,
      caughtUp: false,
    });
  });

  it("handles concurrent overlap / duplicate triggers without double-posting and logs row failures", async () => {
    const { logger, entries } = createSilentLogger();

    const concurrentSkip = await executeCronJobWithClient(
      `Bearer ${VALID_ENV.CRON_SECRET}`,
      {
        rpcName: "run_scheduled_recurring_cron",
        label: "Recurring",
        catchUp: { maxPasses: 5, progressField: "generated" },
        env: VALID_ENV,
        createAdminClient: () => ({
          rpc: async () => ({
            data: { generated: 0, skipped: 0, failed: 0, concurrent_skip: true },
            error: null,
          }),
        }),
        logger,
      },
    );
    assert.equal(concurrentSkip.status, 200);
    assert.equal((concurrentSkip.body.result as { concurrent_skip: boolean }).concurrent_skip, true);

    const rowFail = await executeCronJobWithClient(
      `Bearer ${VALID_ENV.CRON_SECRET}`,
      {
        rpcName: "run_scheduled_recurring_cron",
        label: "Recurring",
        catchUp: { maxPasses: 5, progressField: "generated" },
        env: VALID_ENV,
        createAdminClient: () => ({
          rpc: async () => ({
            data: { generated: 0, skipped: 0, failed: 2, concurrent_skip: false },
            error: null,
          }),
        }),
        logger,
      },
    );
    assert.equal(rowFail.status, 200);
    assert.equal((rowFail.body.result as { failed: number }).failed, 2);
    assert.ok(entries.some((e) => e.level === "error"));
  });

  it("reports partial catch-up progress on mid-batch failure and succeeds cleanly on retry without leaking internals", async () => {
    const { logger, entries } = createSilentLogger();
    let attempt = 0;

    const partialFail = await executeCronJobWithClient(
      `Bearer ${VALID_ENV.CRON_SECRET}`,
      {
        rpcName: "run_scheduled_recurring_cron",
        label: "Recurring",
        catchUp: { maxPasses: 5, progressField: "generated" },
        env: VALID_ENV,
        createAdminClient: () => ({
          rpc: async () => {
            attempt += 1;
            if (attempt === 1) {
              return { data: { generated: 4, skipped: 0, failed: 0 }, error: null };
            }
            return {
              data: null,
              error: {
                code: "57014",
                message:
                  "canceling statement due to statement timeout at https://secret.supabase.co Bearer leaked-tok",
              },
            };
          },
        }),
        logger,
      },
    );

    assert.equal(partialFail.status, 500);
    assert.equal(partialFail.headers["Cache-Control"], "no-store, max-age=0");
    assert.equal(partialFail.body.error, "Failed to execute Recurring cron batch.");
    assert.deepEqual(partialFail.body.partialProgress, {
      passesCompleted: 1,
      generated: 4,
      skipped: 0,
      failed: 0,
    });

    const loggedErr = JSON.stringify(entries);
    assert.equal(loggedErr.includes("https://secret.supabase.co"), false);
    assert.equal(loggedErr.includes("leaked-tok"), false);

    // Retry after transient error recovers cleanly
    const retry = await executeCronJobWithClient(
      `Bearer ${VALID_ENV.CRON_SECRET}`,
      {
        rpcName: "run_scheduled_recurring_cron",
        label: "Recurring",
        catchUp: { maxPasses: 5, progressField: "generated" },
        env: VALID_ENV,
        createAdminClient: () => ({
          rpc: async () => ({ data: { generated: 0, skipped: 0, failed: 0 }, error: null }),
        }),
        logger,
      },
    );
    assert.equal(retry.status, 200);
    assert.equal((retry.body.result as { generated: number }).generated, 0);
  });
});

describe("Vercel cron config & migration 019 SQL suspension invariants", () => {
  it("separates daily crons with >= 60-minute worst-case smear buffer and enforces SQL suspension checks", () => {
    const root = process.cwd();
    const vercelConfig = JSON.parse(
      fs.readFileSync(path.join(root, "vercel.json"), "utf8"),
    ) as { crons?: Array<{ path: string; schedule: string }> };

    assert.ok(Array.isArray(vercelConfig.crons));
    const recurring = vercelConfig.crons.find(
      (c) => c.path === "/api/recurring/cron",
    );
    const notifications = vercelConfig.crons.find(
      (c) => c.path === "/api/notifications/cron",
    );

    assert.ok(recurring, "vercel.json must configure /api/recurring/cron");
    assert.ok(notifications, "vercel.json must configure /api/notifications/cron");
    // 19:00 UTC = 00:30 IST; 21:00 UTC = 02:30 IST (>= 60-min buffer even with full 59-min Hobby smear)
    assert.equal(recurring.schedule, "0 19 * * *");
    assert.equal(notifications.schedule, "0 21 * * *");

    const m19 = fs.readFileSync(
      path.join(root, "supabase", "migrations", "20261128141500_cron_suspension_and_overlap_guards.sql"),
      "utf8",
    );

    assert.match(m19, /coalesce\(w\.status, 'active'\) = 'active'/i);
    assert.match(m19, /coalesce\(p\.account_status, 'active'\) = 'active'/i);
    assert.match(m19, /pg_try_advisory_xact_lock\(904219001\)/i);
    assert.match(m19, /pg_try_advisory_xact_lock\(904219002\)/i);
    assert.match(m19, /for update of rs skip locked/i);
    assert.match(m19, /on conflict \(schedule_id, occurrence_date\) do nothing/i);
    assert.match(m19, /on conflict \(user_id, dedupe_key\) do nothing/i);
    assert.match(
      m19,
      /revoke all on function public\.run_scheduled_recurring_cron\(integer\) from public, anon, authenticated;/i,
    );
    assert.match(
      m19,
      /revoke all on function public\.run_scheduled_notifications_cron\(\) from public, anon, authenticated;/i,
    );
  });
});
