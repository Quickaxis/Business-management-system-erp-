import { fromPaise, toPaise } from "../finance/financial-rules.ts";

export type BudgetKind = "expense_limit" | "income_target";
export type BudgetScopeType = "overall" | "category" | "project";
export type BudgetPeriodType = "monthly" | "quarterly" | "yearly" | "custom";
export type BudgetStatus = "active" | "paused" | "completed" | "archived";
export type BudgetHealthTone = "normal" | "warning" | "exceeded";

export const DEFAULT_BUDGET_THRESHOLDS = [50, 75, 90, 100, 120] as const;

export const BUDGET_KIND_LABELS: Record<BudgetKind, string> = {
  expense_limit: "Expense Budget",
  income_target: "Income Target",
};

export const BUDGET_SCOPE_LABELS: Record<BudgetScopeType, string> = {
  overall: "Overall Workspace",
  category: "Category Specific",
  project: "Project Specific",
};

export const BUDGET_PERIOD_LABELS: Record<BudgetPeriodType, string> = {
  monthly: "Monthly",
  quarterly: "Quarterly",
  yearly: "Yearly",
  custom: "Custom Range",
};

const STRICT_YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseYmdParts(ymd: string): { year: number; month: number; day: number } | null {
  const m = STRICT_YMD_RE.exec(ymd.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function formatYmdUtc(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getTodayIstCalendarYmd(refDate: Date = new Date()): string {
  const ist = new Date(refDate.getTime() + 5.5 * 60 * 60 * 1000);
  return formatYmdUtc(ist);
}

/**
 * Computes exact IST period start/end calendar dates (never assuming 30-day months).
 */
export function computeBudgetPeriodBounds(
  periodType: BudgetPeriodType,
  anchorYmd: string,
  customEndYmd?: string | null,
): { ok: boolean; startDate: string; endDate: string; label: string; errorMessage?: string } {
  const parts = parseYmdParts(anchorYmd);
  if (!parts) {
    return {
      ok: false,
      startDate: anchorYmd,
      endDate: anchorYmd,
      label: "",
      errorMessage: "Enter a valid start date (YYYY-MM-DD).",
    };
  }

  if (periodType === "monthly") {
    const start = new Date(Date.UTC(parts.year, parts.month - 1, 1));
    const end = new Date(Date.UTC(parts.year, parts.month, 0));
    const label = new Date(Date.UTC(parts.year, parts.month - 1, 15)).toLocaleDateString("en-IN", {
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    });
    return { ok: true, startDate: formatYmdUtc(start), endDate: formatYmdUtc(end), label };
  }

  if (periodType === "quarterly") {
    const qIndex = Math.floor((parts.month - 1) / 3);
    const qStartMonth = qIndex * 3 + 1;
    const start = new Date(Date.UTC(parts.year, qStartMonth - 1, 1));
    const end = new Date(Date.UTC(parts.year, qStartMonth + 2, 0));
    return {
      ok: true,
      startDate: formatYmdUtc(start),
      endDate: formatYmdUtc(end),
      label: `Q${qIndex + 1} ${parts.year}`,
    };
  }

  if (periodType === "yearly") {
    const start = new Date(Date.UTC(parts.year, 0, 1));
    const end = new Date(Date.UTC(parts.year, 11, 31));
    return {
      ok: true,
      startDate: formatYmdUtc(start),
      endDate: formatYmdUtc(end),
      label: `FY/CY ${parts.year}`,
    };
  }

  // Custom range
  const endParts = customEndYmd ? parseYmdParts(customEndYmd) : null;
  if (!endParts) {
    return {
      ok: false,
      startDate: anchorYmd,
      endDate: anchorYmd,
      label: "",
      errorMessage: "Custom budget requires a valid end date (YYYY-MM-DD).",
    };
  }
  const cleanStart = `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
  const cleanEnd = `${endParts.year}-${String(endParts.month).padStart(2, "0")}-${String(endParts.day).padStart(2, "0")}`;
  if (cleanEnd < cleanStart) {
    return {
      ok: false,
      startDate: cleanStart,
      endDate: cleanEnd,
      label: "",
      errorMessage: "Budget end date must be on or after the start date.",
    };
  }

  return {
    ok: true,
    startDate: cleanStart,
    endDate: cleanEnd,
    label: `${cleanStart} to ${cleanEnd}`,
  };
}

/**
 * Advances a recurring budget safely to the immediate next period without overlaps.
 */
export function computeNextRecurringBudgetPeriod(
  periodType: Exclude<BudgetPeriodType, "custom">,
  currentStartYmd: string,
): { startDate: string; endDate: string; label: string } | null {
  const parts = parseYmdParts(currentStartYmd);
  if (!parts) return null;

  let nextAnchor: Date;
  if (periodType === "monthly") {
    nextAnchor = new Date(Date.UTC(parts.year, parts.month, 1));
  } else if (periodType === "quarterly") {
    const qStartMonth = Math.floor((parts.month - 1) / 3) * 3 + 1;
    nextAnchor = new Date(Date.UTC(parts.year, qStartMonth + 2, 1));
  } else {
    nextAnchor = new Date(Date.UTC(parts.year + 1, 0, 1));
  }

  const res = computeBudgetPeriodBounds(periodType, formatYmdUtc(nextAnchor));
  return res.ok ? { startDate: res.startDate, endDate: res.endDate, label: res.label } : null;
}

export interface BudgetUsageEvaluation {
  allocated: number;
  actual: number;
  pending: number;
  remaining: number;
  overAmount: number;
  percentUsed: number;
  percentWithPending: number;
  healthTone: BudgetHealthTone;
  crossedThresholds: number[];
  highestCrossedThreshold: number | null;
}

export function evaluateBudgetUsage({
  allocatedAmount,
  actualAmount,
  pendingAmount = 0,
  thresholds = DEFAULT_BUDGET_THRESHOLDS,
  budgetKind = "expense_limit",
}: {
  allocatedAmount: number;
  actualAmount: number;
  pendingAmount?: number;
  thresholds?: readonly number[];
  budgetKind?: BudgetKind;
}): BudgetUsageEvaluation {
  const allocPaise = Math.max(0, toPaise(allocatedAmount));
  const actPaise = Math.max(0, toPaise(actualAmount));
  const pendPaise = Math.max(0, toPaise(pendingAmount));

  const remPaise = Math.max(0, allocPaise - actPaise);
  const overPaise = Math.max(0, actPaise - allocPaise);

  const percentUsed =
    allocPaise > 0 ? Math.round((actPaise / allocPaise) * 1000) / 10 : 0;
  const percentWithPending =
    allocPaise > 0
      ? Math.round(((actPaise + pendPaise) / allocPaise) * 1000) / 10
      : 0;

  let healthTone: BudgetHealthTone = "normal";
  if (budgetKind === "expense_limit") {
    if (percentUsed >= 100) healthTone = "exceeded";
    else if (percentUsed >= 75) healthTone = "warning";
  } else {
    // Income target: >=100% achieved is positive ('normal'), <50% can stay 'warning' or 'normal'
    healthTone = percentUsed >= 100 ? "normal" : percentUsed >= 50 ? "normal" : "warning";
  }

  const sortedThresholds = [...new Set(thresholds.filter((n) => n >= 1 && n <= 1000))].sort(
    (a, b) => a - b,
  );
  const crossedThresholds = sortedThresholds.filter((t) => percentUsed >= t);
  const highestCrossedThreshold =
    crossedThresholds.length > 0
      ? crossedThresholds[crossedThresholds.length - 1]
      : null;

  return {
    allocated: fromPaise(allocPaise),
    actual: fromPaise(actPaise),
    pending: fromPaise(pendPaise),
    remaining: fromPaise(remPaise),
    overAmount: fromPaise(overPaise),
    percentUsed,
    percentWithPending,
    healthTone,
    crossedThresholds,
    highestCrossedThreshold,
  };
}

/**
 * Computes exact budget usage from raw transaction rows purely in TypeScript
 * (mirrors get_budgets_actual_totals SQL logic for unit testing and fallbacks).
 */
export function calculateBudgetActualsFromTransactions(
  budget: {
    workspaceId: string;
    budgetKind: BudgetKind;
    scopeType: BudgetScopeType;
    category: string | null;
    projectId: string | null;
    startDate: string;
    endDate: string;
  },
  transactions: ReadonlyArray<{
    workspaceId: string;
    direction: "in" | "out";
    amount: number | string;
    status: string;
    transactionDate: string;
    category?: string | null;
    projectId?: string | null;
    deletedAt?: string | null;
  }>,
): {
  actualAmount: number;
  pendingAmount: number;
  settledCount: number;
  pendingCount: number;
} {
  const expectedDirection = budget.budgetKind === "income_target" ? "in" : "out";
  let actualPaise = 0;
  let pendingPaise = 0;
  let settledCount = 0;
  let pendingCount = 0;

  for (const tx of transactions) {
    if (tx.workspaceId !== budget.workspaceId) continue;
    if (tx.deletedAt) continue;
    if (tx.status === "cancelled") continue;
    if (tx.direction !== expectedDirection) continue;

    // Convert timestamp into IST calendar date YYYY-MM-DD
    const d = new Date(tx.transactionDate);
    if (Number.isNaN(d.getTime())) continue;
    const istYmd = formatYmdUtc(new Date(d.getTime() + 5.5 * 60 * 60 * 1000));
    if (istYmd < budget.startDate || istYmd > budget.endDate) continue;

    if (budget.scopeType === "category") {
      const normalizedCat = tx.category?.trim() || "General";
      if (normalizedCat !== (budget.category?.trim() || "General")) continue;
    } else if (budget.scopeType === "project") {
      if (!budget.projectId || tx.projectId !== budget.projectId) continue;
    }

    const p = toPaise(tx.amount);
    if (
      tx.status === "recorded" ||
      tx.status === "proof_attached" ||
      tx.status === "reconciled"
    ) {
      actualPaise += p;
      settledCount += 1;
    } else if (tx.status === "pending" || tx.status === "initiated") {
      pendingPaise += p;
      pendingCount += 1;
    }
  }

  return {
    actualAmount: fromPaise(actualPaise),
    pendingAmount: fromPaise(pendingPaise),
    settledCount,
    pendingCount,
  };
}

export interface BudgetPortfolioSummary {
  activeExpenseCount: number;
  activeIncomeTargetCount: number;
  overBudgetCount: number;
  warningBudgetCount: number;
  allocatedExpenseHeadline: number;
  actualExpenseHeadline: number;
  remainingExpenseHeadline: number;
  targetIncomeTotal: number;
  actualIncomeTotal: number;
  incomeAchievementPct: number;
}

/**
 * Summarizes active budgets cleanly without double-counting Overall workspace budgets
 * together with nested Category/Project budgets inside the same workspace.
 */
export function summarizeBudgetPortfolio(
  budgets: ReadonlyArray<{
    workspaceId: string;
    status: BudgetStatus;
    budgetKind: BudgetKind;
    scopeType: BudgetScopeType;
    allocated: number;
    actual: number;
    percentUsed: number;
  }>,
): BudgetPortfolioSummary {
  const activeExpense = budgets.filter(
    (b) => b.status === "active" && b.budgetKind === "expense_limit",
  );
  const activeIncome = budgets.filter(
    (b) => b.status === "active" && b.budgetKind === "income_target",
  );

  // Deduplicate per workspace: if a workspace defines an active 'overall' expense budget,
  // use that overall cap + spending for the headline portfolio total; otherwise sum non-overlapping scoped budgets.
  const overallWorkspaces = new Set<string>(
    activeExpense.filter((b) => b.scopeType === "overall").map((b) => b.workspaceId),
  );

  let allocExpPaise = 0;
  let actualExpPaise = 0;
  for (const b of activeExpense) {
    if (overallWorkspaces.has(b.workspaceId) && b.scopeType !== "overall") {
      continue;
    }
    allocExpPaise += toPaise(b.allocated);
    actualExpPaise += toPaise(b.actual);
  }

  const overallIncomeWorkspaces = new Set<string>(
    activeIncome.filter((b) => b.scopeType === "overall").map((b) => b.workspaceId),
  );
  let targetIncPaise = 0;
  let actualIncPaise = 0;
  for (const b of activeIncome) {
    if (overallIncomeWorkspaces.has(b.workspaceId) && b.scopeType !== "overall") {
      continue;
    }
    targetIncPaise += toPaise(b.allocated);
    actualIncPaise += toPaise(b.actual);
  }

  return {
    activeExpenseCount: activeExpense.length,
    activeIncomeTargetCount: activeIncome.length,
    overBudgetCount: activeExpense.filter((b) => b.percentUsed >= 100).length,
    warningBudgetCount: activeExpense.filter(
      (b) => b.percentUsed >= 75 && b.percentUsed < 100,
    ).length,
    allocatedExpenseHeadline: fromPaise(allocExpPaise),
    actualExpenseHeadline: fromPaise(actualExpPaise),
    remainingExpenseHeadline: fromPaise(Math.max(0, allocExpPaise - actualExpPaise)),
    targetIncomeTotal: fromPaise(targetIncPaise),
    actualIncomeTotal: fromPaise(actualIncPaise),
    incomeAchievementPct:
      targetIncPaise > 0
        ? Math.round((actualIncPaise / targetIncPaise) * 1000) / 10
        : 0,
  };
}

export function buildBudgetAlertDedupeKey(
  budgetId: string,
  periodStartYmd: string,
  threshold: number,
): string {
  return `budget_alert:${budgetId}:${periodStartYmd}:${threshold}`;
}

