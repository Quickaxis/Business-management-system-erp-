import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildBudgetAlertDedupeKey,
  calculateBudgetActualsFromTransactions,
  computeBudgetPeriodBounds,
  computeNextRecurringBudgetPeriod,
  evaluateBudgetUsage,
  summarizeBudgetPortfolio,
} from "./budget-utils.ts";
import { budgetCreateSchema } from "../validation/business-schemas.ts";
import {
  formatActionLabel,
  resolveAuditActionKind,
  resolveAuditEntityHref,
  resolveAuditModuleKey,
} from "../audit/audit-log-utils.ts";

describe("Budget period boundary arithmetic (IST & variable month lengths)", () => {
  it("computes leap-year February and 31-day month endings accurately without 30-day assumptions", () => {
    const feb2024 = computeBudgetPeriodBounds("monthly", "2024-02-14");
    assert.equal(feb2024.ok, true);
    assert.equal(feb2024.startDate, "2024-02-01");
    assert.equal(feb2024.endDate, "2024-02-29");

    const feb2026 = computeBudgetPeriodBounds("monthly", "2026-02-03");
    assert.equal(feb2026.ok, true);
    assert.equal(feb2026.startDate, "2026-02-01");
    assert.equal(feb2026.endDate, "2026-02-28");

    const q4 = computeBudgetPeriodBounds("quarterly", "2026-11-28");
    assert.equal(q4.ok, true);
    assert.equal(q4.startDate, "2026-10-01");
    assert.equal(q4.endDate, "2026-12-31");
    assert.equal(q4.label, "Q4 2026");

    const nextQ = computeNextRecurringBudgetPeriod("quarterly", "2026-10-01");
    assert.deepEqual(nextQ, {
      startDate: "2027-01-01",
      endDate: "2027-03-31",
      label: "Q1 2027",
    });
  });

  it("rejects inverted custom ranges safely", () => {
    const invalid = computeBudgetPeriodBounds("custom", "2026-11-20", "2026-11-10");
    assert.equal(invalid.ok, false);
  });
});

describe("Budget spending & income target calculation precision", () => {
  const wsA = "11111111-1111-4111-8111-111111111111";
  const wsB = "22222222-2222-4222-8222-222222222222";
  const projA = "33333333-3333-4333-8333-333333333333";

  const sampleTxs = [
    // Settled category expense in wsA (0.10 + 0.20 = 0.30 precision check + 4999.70 = 5000.00)
    {
      workspaceId: wsA,
      direction: "out" as const,
      amount: "0.10",
      status: "recorded",
      transactionDate: "2026-11-10T10:00:00.000Z",
      category: "Materials & Supplies",
      projectId: projA,
      deletedAt: null,
    },
    {
      workspaceId: wsA,
      direction: "out" as const,
      amount: "4999.90",
      status: "proof_attached",
      transactionDate: "2026-11-27T18:45:00.000Z", // 2026-11-28 00:15 IST -> inside Nov!
      category: "Materials & Supplies",
      projectId: projA,
      deletedAt: null,
    },
    // Pending expense (tracked separately as pendingAmount)
    {
      workspaceId: wsA,
      direction: "out" as const,
      amount: "1000.00",
      status: "pending",
      transactionDate: "2026-11-12T10:00:00.000Z",
      category: "Materials & Supplies",
      projectId: projA,
      deletedAt: null,
    },
    // Cancelled transaction (MUST be excluded)
    {
      workspaceId: wsA,
      direction: "out" as const,
      amount: "25000.00",
      status: "cancelled",
      transactionDate: "2026-11-15T10:00:00.000Z",
      category: "Materials & Supplies",
      projectId: projA,
      deletedAt: null,
    },
    // Soft-deleted transaction in Recycle Bin (MUST be excluded until restored)
    {
      workspaceId: wsA,
      direction: "out" as const,
      amount: "12000.00",
      status: "reconciled",
      transactionDate: "2026-11-16T10:00:00.000Z",
      category: "Materials & Supplies",
      projectId: projA,
      deletedAt: "2026-11-20T05:00:00.000Z",
    },
    // Foreign workspace transaction (MUST be isolated)
    {
      workspaceId: wsB,
      direction: "out" as const,
      amount: "8000.00",
      status: "recorded",
      transactionDate: "2026-11-16T10:00:00.000Z",
      category: "Materials & Supplies",
      deletedAt: null,
    },
    // Money In income transaction in wsA
    {
      workspaceId: wsA,
      direction: "in" as const,
      amount: "15000.00",
      status: "reconciled",
      transactionDate: "2026-11-18T10:00:00.000Z",
      category: "Customer Payment",
      deletedAt: null,
    },
  ];

  it("excludes cancelled, soft-deleted, pending, and foreign-workspace rows from settled actuals", () => {
    const calc = calculateBudgetActualsFromTransactions(
      {
        workspaceId: wsA,
        budgetKind: "expense_limit",
        scopeType: "category",
        category: "Materials & Supplies",
        projectId: null,
        startDate: "2026-11-01",
        endDate: "2026-11-30",
      },
      sampleTxs,
    );

    assert.equal(calc.actualAmount, 5000);
    assert.equal(calc.pendingAmount, 1000);
    assert.equal(calc.settledCount, 2);
    assert.equal(calc.pendingCount, 1);

    // Restoring soft-deleted transaction brings total to 17000
    const restoredTxs = sampleTxs.map((tx, idx) =>
      idx === 4 ? { ...tx, deletedAt: null } : tx,
    );
    const afterRestore = calculateBudgetActualsFromTransactions(
      {
        workspaceId: wsA,
        budgetKind: "expense_limit",
        scopeType: "project",
        category: null,
        projectId: projA,
        startDate: "2026-11-01",
        endDate: "2026-11-30",
      },
      restoredTxs,
    );
    assert.equal(afterRestore.actualAmount, 17000);
  });

  it("evaluates income targets separately without mixing them into expense portfolio totals", () => {
    const incCalc = calculateBudgetActualsFromTransactions(
      {
        workspaceId: wsA,
        budgetKind: "income_target",
        scopeType: "overall",
        category: null,
        projectId: null,
        startDate: "2026-11-01",
        endDate: "2026-11-30",
      },
      sampleTxs,
    );
    assert.equal(incCalc.actualAmount, 15000);

    // Portfolio deduplication: overall + category in same workspace must NOT double count
    const portfolio = summarizeBudgetPortfolio([
      {
        workspaceId: wsA,
        status: "active",
        budgetKind: "expense_limit",
        scopeType: "overall",
        allocated: 20000,
        actual: 5000,
        percentUsed: 25,
      },
      {
        workspaceId: wsA,
        status: "active",
        budgetKind: "expense_limit",
        scopeType: "category",
        allocated: 10000,
        actual: 5000,
        percentUsed: 50,
      },
      {
        workspaceId: wsA,
        status: "active",
        budgetKind: "income_target",
        scopeType: "overall",
        allocated: 30000,
        actual: 15000,
        percentUsed: 50,
      },
    ]);

    assert.equal(portfolio.allocatedExpenseHeadline, 20000);
    assert.equal(portfolio.actualExpenseHeadline, 5000);
    assert.equal(portfolio.targetIncomeTotal, 30000);
    assert.equal(portfolio.incomeAchievementPct, 50);
  });
});

describe("Thresholds, duplicate alert keys, validation & Audit Log integration", () => {
  const wsA = "11111111-1111-4111-8111-111111111111";

  it("detects highest crossed threshold and produces stable period-scoped dedupe keys", () => {
    const u80 = evaluateBudgetUsage({ allocatedAmount: 10000, actualAmount: 8000 });
    assert.equal(u80.percentUsed, 80);
    assert.equal(u80.healthTone, "warning");
    assert.equal(u80.highestCrossedThreshold, 75);

    const u125 = evaluateBudgetUsage({ allocatedAmount: 10000, actualAmount: 12500 });
    assert.equal(u125.percentUsed, 125);
    assert.equal(u125.overAmount, 2500);
    assert.equal(u125.healthTone, "exceeded");
    assert.equal(u125.highestCrossedThreshold, 120);

    const k1 = buildBudgetAlertDedupeKey(wsA, "2026-11-01", 120);
    const kNextMonth = buildBudgetAlertDedupeKey(wsA, "2026-12-01", 120);
    assert.equal(k1, `budget_alert:${wsA}:2026-11-01:120`);
    assert.notEqual(k1, kNextMonth);
  });

  it("enforces budget schema target rules and integrates with Audit Log utilities", () => {
    const badCat = budgetCreateSchema.safeParse({
      workspaceId: wsA,
      name: "Missing category budget",
      budgetKind: "expense_limit",
      scopeType: "category",
      amount: 5000,
      periodType: "monthly",
      startDate: "2026-11-01",
    });
    assert.equal(badCat.success, false);

    const badCustomRecurring = budgetCreateSchema.safeParse({
      workspaceId: wsA,
      name: "Invalid custom recurring",
      budgetKind: "expense_limit",
      scopeType: "overall",
      amount: 5000,
      periodType: "custom",
      isRecurring: true,
      startDate: "2026-11-01",
      endDate: "2026-11-15",
    });
    assert.equal(badCustomRecurring.success, false);

    assert.equal(resolveAuditModuleKey("budgets"), "finance");
    assert.equal(resolveAuditActionKind("budgets.created"), "create");
    assert.equal(
      formatActionLabel("budgets.archived", "finance", {}),
      "Budget Archived",
    );
    assert.equal(
      resolveAuditEntityHref("budgets", wsA, "update", {}),
      `/budgets/${wsA}`,
    );
  });
});

