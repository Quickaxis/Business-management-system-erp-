import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { timingSafeEqual } from "node:crypto";
import {
  buildNotificationDedupeKey,
  classifyRecurringNotificationState,
  computeReminderDueAtIso,
  evaluateReminderDueState,
  resolveAuthorizedNotificationScopes,
  resolveReminderActionHref,
  sanitizeInternalActionHref,
  sortNotificationsByPriority,
} from "./notification-utils.ts";
import {
  formatActionLabel,
  resolveAuditActionKind,
  resolveAuditEntityHref,
  resolveAuditModuleKey,
} from "../audit/audit-log-utils.ts";
import {
  notificationReadSchema,
  reminderCreateSchema,
  reminderStatusUpdateSchema,
} from "../validation/business-schemas.ts";

describe("Reminder creation validation & IST date/time handling", () => {
  const wsId = "11111111-1111-4111-8111-111111111111";
  const txId = "22222222-2222-4222-8222-222222222222";

  it("computes deterministic IST (+05:30) timestamps and defaults time cleanly to 09:00 IST", () => {
    const defaultTimeIso = computeReminderDueAtIso("2026-11-28", null);
    assert.equal(defaultTimeIso, "2026-11-28T03:30:00.000Z");

    const explicitTimeIso = computeReminderDueAtIso("2026-11-28", "14:45");
    assert.equal(explicitTimeIso, "2026-11-28T09:15:00.000Z");

    // Rejects impossible calendar dates like Feb 30
    assert.equal(computeReminderDueAtIso("2026-02-30", "10:00"), null);
    assert.equal(computeReminderDueAtIso("2026-11-28", "25:99"), null);
  });

  it("validates reminder creation payloads and paired entity links", () => {
    const valid = reminderCreateSchema.safeParse({
      workspaceId: wsId,
      title: "Call landlord regarding rent receipt",
      description: "Need GST receipt for November payment",
      dueDate: "2026-11-30",
      dueTime: "16:30",
      priority: "high",
      entityType: "transaction",
      entityId: txId,
    });
    assert.equal(valid.success, true);

    const brokenPair = reminderCreateSchema.safeParse({
      workspaceId: wsId,
      title: "Unpaired entity link",
      dueDate: "2026-11-30",
      entityType: "transaction",
      entityId: "",
    });
    assert.equal(brokenPair.success, false);
  });

  it("evaluates pending, overdue, due_today, completed, and dismissed reminder states accurately", () => {
    const now = new Date("2026-11-28T06:00:00.000Z"); // 11:30 IST
    assert.equal(
      evaluateReminderDueState({
        status: "pending",
        dueDate: "2026-11-27",
        todayIstYmd: "2026-11-28",
        now,
      }),
      "overdue",
    );
    assert.equal(
      evaluateReminderDueState({
        status: "pending",
        dueDate: "2026-11-28",
        dueTime: "10:00",
        dueAtIso: "2026-11-28T04:30:00.000Z", // 10:00 IST < 11:30 IST
        todayIstYmd: "2026-11-28",
        now,
      }),
      "overdue",
    );
    assert.equal(
      evaluateReminderDueState({
        status: "pending",
        dueDate: "2026-11-28",
        dueTime: "18:00",
        dueAtIso: "2026-11-28T12:30:00.000Z", // 18:00 IST > 11:30 IST
        todayIstYmd: "2026-11-28",
        now,
      }),
      "due_today",
    );
    assert.equal(
      evaluateReminderDueState({
        status: "completed",
        dueDate: "2026-11-20",
        todayIstYmd: "2026-11-28",
        now,
      }),
      "completed",
    );
    assert.equal(
      evaluateReminderDueState({
        status: "dismissed",
        dueDate: "2026-11-20",
        todayIstYmd: "2026-11-28",
        now,
      }),
      "dismissed",
    );
  });
});

describe("Notification deduplication, recurring integration, and priority sorting", () => {
  it("generates stable dedupe keys preventing duplicate notifications across cron retries", () => {
    const scheduleId = "33333333-3333-4333-8333-333333333333";
    const k1 = buildNotificationDedupeKey("recurring_due", scheduleId, "2026-11-28");
    const k2 = buildNotificationDedupeKey("recurring_due", scheduleId, "2026-11-28");
    const nextRunKey = buildNotificationDedupeKey("recurring_due", scheduleId, "2026-12-28");

    assert.equal(k1, k2);
    assert.notEqual(k1, nextRunKey);

    // Uniqueness enforced via in-memory Set matching PostgreSQL UNIQUE (user_id, dedupe_key)
    const seen = new Set<string>();
    const insertOnce = (userId: string, key: string) => {
      const composite = `${userId}::${key}`;
      if (seen.has(composite)) return false;
      seen.add(composite);
      return true;
    };
    assert.equal(insertOnce("user-a", k1), true);
    assert.equal(insertOnce("user-a", k2), false);
    assert.equal(insertOnce("user-b", k1), true);
  });

  it("classifies upcoming, due, and missed/failed recurring schedules while ignoring paused/cancelled/completed", () => {
    assert.equal(
      classifyRecurringNotificationState({
        status: "active",
        executionMode: "auto",
        nextRunDate: "2026-11-27",
        todayIstYmd: "2026-11-28",
      }),
      "recurring_failed",
    );
    assert.equal(
      classifyRecurringNotificationState({
        status: "active",
        executionMode: "review",
        nextRunDate: "2026-11-27",
        todayIstYmd: "2026-11-28",
      }),
      "recurring_due",
    );
    assert.equal(
      classifyRecurringNotificationState({
        status: "active",
        executionMode: "auto",
        nextRunDate: "2026-12-01",
        todayIstYmd: "2026-11-28",
      }),
      "recurring_upcoming",
    );
    assert.equal(
      classifyRecurringNotificationState({
        status: "active",
        executionMode: "auto",
        nextRunDate: "2026-12-10",
        todayIstYmd: "2026-11-28",
      }),
      null,
    );
    assert.equal(
      classifyRecurringNotificationState({
        status: "paused",
        executionMode: "auto",
        nextRunDate: "2026-11-28",
        todayIstYmd: "2026-11-28",
      }),
      null,
    );
    assert.equal(
      classifyRecurringNotificationState({
        status: "cancelled",
        executionMode: "review",
        nextRunDate: "2026-11-28",
        todayIstYmd: "2026-11-28",
      }),
      null,
    );
  });

  it("prioritizes unread critical alerts before read or informational notifications", () => {
    const sorted = sortNotificationsByPriority([
      {
        id: "read-crit",
        isRead: true,
        severity: "critical",
        createdAt: "2026-11-28T09:00:00.000Z",
      },
      {
        id: "unread-info",
        isRead: false,
        severity: "info",
        createdAt: "2026-11-28T10:00:00.000Z",
      },
      {
        id: "unread-crit",
        isRead: false,
        severity: "critical",
        createdAt: "2026-11-28T08:00:00.000Z",
      },
    ]);
    assert.deepEqual(
      sorted.map((x) => x.id),
      ["unread-crit", "unread-info", "read-crit"],
    );
  });
});

describe("Authorization, workspace/personal isolation, XSS link safety & audit integration", () => {
  const companyWs = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const personalWs = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const foreignWs = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

  it("blocks unauthorized cross-workspace scope escalation cleanly", () => {
    const res = resolveAuthorizedNotificationScopes(
      [companyWs, personalWs],
      [companyWs, foreignWs],
    );
    assert.equal(res.ok, false);

    // Consolidated company scope must exclude personal workspace automatically
    const consolidatedOnly = resolveAuthorizedNotificationScopes([companyWs]);
    assert.equal(consolidatedOnly.ok, true);
    assert.deepEqual(consolidatedOnly.targetWorkspaceIds, [companyWs]);
  });

  it("sanitizes action URLs against open redirect / javascript XSS payloads", () => {
    assert.equal(sanitizeInternalActionHref("https://evil.example/phish"), "/notifications");
    assert.equal(sanitizeInternalActionHref("//evil.example"), "/notifications");
    assert.equal(sanitizeInternalActionHref("javascript:alert(1)"), "/notifications");
    assert.equal(sanitizeInternalActionHref("/money/abc-123"), "/money/abc-123");
    assert.equal(
      resolveReminderActionHref("recurring_schedule", "1234"),
      "/recurring",
    );
  });

  it("validates cron Bearer secrets in constant time and enforces notification/reminder mutation schemas", () => {
    const check = (header: string | null, secret: string) => {
      if (!header || !header.startsWith("Bearer ")) return false;
      const a = Buffer.from(header.slice(7).trim(), "utf8");
      const b = Buffer.from(secret.trim(), "utf8");
      return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
    };
    assert.equal(check("Bearer super-secret-token", "super-secret-token"), true);
    assert.equal(check("Bearer wrong-token", "super-secret-token"), false);
    assert.equal(check(null, "super-secret-token"), false);

    assert.equal(
      notificationReadSchema.safeParse({ notificationId: companyWs, isRead: true }).success,
      true,
    );
    assert.equal(
      reminderStatusUpdateSchema.safeParse({
        reminderId: companyWs,
        workspaceId: personalWs,
        status: "dismissed",
      }).success,
      true,
    );
  });

  it("maps reminder lifecycle events into Audit Log utilities accurately", () => {
    assert.equal(resolveAuditModuleKey("reminders"), "reminders");
    assert.equal(resolveAuditActionKind("reminders.created"), "create");
    assert.equal(resolveAuditActionKind("reminders.dismissed"), "update");
    assert.equal(
      formatActionLabel("reminders.completed", "reminders", {}),
      "Reminder Completed",
    );
    assert.equal(
      resolveAuditEntityHref("reminders", companyWs, "update", {}),
      "/notifications?tab=reminders",
    );
  });
});

