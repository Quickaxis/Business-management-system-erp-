import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeNextOccurrenceYmd,
  evaluateRecurringExecutionGuard,
  formatRecurringFrequencyLabel,
  getTodayIstYmd,
  parseStrictCalendarYmd,
} from "./recurring.ts";
import { sumActiveTransactionsPaise } from "../recycle-bin/recycle-bin-utils.ts";
import {
  formatActionLabel,
  resolveAuditActionKind,
  resolveAuditEntityHref,
} from "../audit/audit-log-utils.ts";

describe("recurrence frequency and month-end date calculations", () => {
  it("handles Jan 31 monthly recurrence across short months and leap Feb without skipping months", () => {
    // 2026 (non-leap): Jan 31 -> Feb 28 -> Mar 31 -> Apr 30 -> May 31
    const feb = computeNextOccurrenceYmd({
      anchorDay: 31,
      currentDateYmd: "2026-01-31",
      frequency: "monthly",
    });
    assert.equal(feb, "2026-02-28");

    const mar = computeNextOccurrenceYmd({
      anchorDay: 31,
      currentDateYmd: feb,
      frequency: "monthly",
    });
    assert.equal(mar, "2026-03-31");

    const apr = computeNextOccurrenceYmd({
      anchorDay: 31,
      currentDateYmd: mar,
      frequency: "monthly",
    });
    assert.equal(apr, "2026-04-30");

    const may = computeNextOccurrenceYmd({
      anchorDay: 31,
      currentDateYmd: apr,
      frequency: "monthly",
    });
    assert.equal(may, "2026-05-31");
  });

  it("handles leap-year Feb 29 yearly recurrence cleanly", () => {
    const y2025 = computeNextOccurrenceYmd({
      anchorDay: 29,
      currentDateYmd: "2024-02-29",
      frequency: "yearly",
    });
    assert.equal(y2025, "2025-02-28");

    const y2028 = computeNextOccurrenceYmd({
      anchorDay: 29,
      currentDateYmd: "2027-02-28",
      frequency: "yearly",
    });
    assert.equal(y2028, "2028-02-29");
  });

  it("computes daily, weekly, quarterly, and custom intervals accurately", () => {
    assert.equal(
      computeNextOccurrenceYmd({
        anchorDay: 28,
        currentDateYmd: "2026-11-28",
        frequency: "daily",
      }),
      "2026-11-29",
    );
    assert.equal(
      computeNextOccurrenceYmd({
        anchorDay: 28,
        currentDateYmd: "2026-11-28",
        frequency: "weekly",
      }),
      "2026-12-05",
    );
    assert.equal(
      computeNextOccurrenceYmd({
        anchorDay: 30,
        currentDateYmd: "2026-11-30",
        frequency: "quarterly",
      }),
      "2027-02-28",
    );
    assert.equal(
      computeNextOccurrenceYmd({
        anchorDay: 15,
        currentDateYmd: "2026-11-15",
        frequency: "custom",
        customInterval: 2,
        customUnit: "weeks",
      }),
      "2026-11-29",
    );
  });

  it("validates strict calendar dates and Asia/Kolkata timezone boundary cleanly", () => {
    assert.equal(parseStrictCalendarYmd("2026-02-30"), null);
    assert.deepEqual(parseStrictCalendarYmd("2024-02-29"), {
      year: 2024,
      month: 2,
      day: 29,
    });
    // 2026-11-27T19:00:00Z is 2026-11-28 00:30 IST
    assert.equal(
      getTodayIstYmd(new Date("2026-11-27T19:00:00.000Z")),
      "2026-11-28",
    );
    assert.equal(
      formatRecurringFrequencyLabel("custom", 3, "months"),
      "Every 3 months",
    );
  });
});

describe("recurring schedule execution guards and idempotency", () => {
  it("blocks execution on paused, cancelled, completed, past-end-date, and future-dated schedules", () => {
    assert.equal(
      evaluateRecurringExecutionGuard({
        status: "paused",
        nextRunDate: "2026-11-28",
        endDate: null,
        operation: "generate",
        asOfDateYmd: "2026-11-28",
      }).ok,
      false,
    );

    assert.equal(
      evaluateRecurringExecutionGuard({
        status: "cancelled",
        nextRunDate: "2026-11-28",
        endDate: null,
        operation: "generate",
        asOfDateYmd: "2026-11-28",
      }).ok,
      false,
    );

    assert.equal(
      evaluateRecurringExecutionGuard({
        status: "active",
        nextRunDate: "2026-12-05",
        endDate: "2026-12-01",
        operation: "generate",
        asOfDateYmd: "2026-12-05",
      }).ok,
      false,
    );

    // Prevents premature future generation
    assert.equal(
      evaluateRecurringExecutionGuard({
        status: "active",
        nextRunDate: "2026-12-10",
        endDate: null,
        operation: "generate",
        asOfDateYmd: "2026-11-28",
      }).ok,
      false,
    );
  });

  it("allows skipping an active upcoming occurrence and blocks duplicate processing of the same date", () => {
    const processed = new Set<string>(["2026-11-01"]);

    assert.equal(
      evaluateRecurringExecutionGuard({
        status: "active",
        nextRunDate: "2026-11-01",
        endDate: null,
        operation: "generate",
        asOfDateYmd: "2026-11-28",
        processedDates: processed,
      }).ok,
      false,
    );

    assert.equal(
      evaluateRecurringExecutionGuard({
        status: "active",
        nextRunDate: "2026-12-01",
        endDate: null,
        operation: "skip",
        asOfDateYmd: "2026-11-28",
        processedDates: processed,
      }).ok,
      true,
    );
  });
});

describe("financial consistency, Recycle Bin parity, and audit integration", () => {
  it("counts generated transactions once and excludes them when moved to Recycle Bin", () => {
    const generated: Array<{
      direction: "in" | "out";
      amount: number;
      status: string;
      deletedAt: string | null;
    }> = [
      { direction: "out", amount: 25000, status: "recorded", deletedAt: null },
      { direction: "in", amount: 60000, status: "recorded", deletedAt: null },
    ];
    const initial = sumActiveTransactionsPaise(generated);
    assert.equal(initial.totalOut, 25000);
    assert.equal(initial.totalIn, 60000);

    // Move generated transaction to Recycle Bin without touching schedule totals
    generated[0] = {
      ...generated[0]!,
      deletedAt: "2026-11-28T05:00:00.000Z",
    };
    const afterRecycle = sumActiveTransactionsPaise(generated);
    assert.equal(afterRecycle.totalOut, 0);
    assert.equal(afterRecycle.totalIn, 60000);
  });

  it("maps recurring audit actions and entity routes accurately", () => {
    assert.equal(
      resolveAuditActionKind("recurring_schedules.occurrence_generated"),
      "create",
    );
    assert.equal(
      resolveAuditActionKind("recurring_schedules.cancelled"),
      "delete",
    );
    assert.equal(
      formatActionLabel("recurring_schedules.paused", "finance", {}),
      "Recurring Schedule Paused",
    );
    assert.equal(
      formatActionLabel("recurring_schedules.occurrence_skipped", "finance", {}),
      "Recurring Occurrence Skipped",
    );
    assert.equal(
      resolveAuditEntityHref(
        "recurring_schedules",
        "11111111-1111-4111-8111-111111111111",
        "create",
      ),
      "/recurring",
    );
  });
});
