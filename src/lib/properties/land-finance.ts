import { fromPaise, toPaise } from "../finance/financial-rules.ts";
import type {
  PaymentStatus,
  PropertyBudgetRecord,
} from "../../types/workspace.ts";

export interface PropertyFinanceTxInput {
  id: string;
  direction: "in" | "out";
  amount: number;
  category: string;
  status: PaymentStatus;
}

export interface PropertyBudgetVsActualRow {
  category: string;
  budgetAmount: number;
  paidAmount: number;
  pendingAmount: number;
  committedAmount: number;
  remainingAmount: number;
  utilizationPct: number;
  overBudget: boolean;
}

export interface PropertyLandFinanceSummary {
  totalRecordedExpenses: number;
  paidExpenses: number;
  pendingPayables: number;
  totalRecordedIncome: number;
  receivedIncome: number;
  pendingReceivables: number;
  /** Settled Money In minus settled Money Out (strictly cash flow, never accounting profit) */
  netCashFlow: number;
  totalBudget: number;
  totalBudgetCommitted: number;
  totalBudgetRemaining: number;
  budgetRows: PropertyBudgetVsActualRow[];
}

const SETTLED_STATUSES = new Set<PaymentStatus>([
  "recorded",
  "proof_attached",
  "reconciled",
]);
const PENDING_STATUSES = new Set<PaymentStatus>(["pending", "initiated"]);

export function computePropertyLandFinanceSummary(params: {
  transactions: PropertyFinanceTxInput[];
  budgets: Pick<PropertyBudgetRecord, "category" | "budgetAmount">[];
}): PropertyLandFinanceSummary {
  let paidExpensesPaise = 0;
  let pendingPayablesPaise = 0;
  let receivedIncomePaise = 0;
  let pendingReceivablesPaise = 0;

  const expenseByCategory = new Map<
    string,
    { paidPaise: number; pendingPaise: number }
  >();

  for (const tx of params.transactions) {
    if (tx.status === "cancelled") continue;
    const paise = toPaise(tx.amount);
    if (paise <= 0) continue;

    const isSettled = SETTLED_STATUSES.has(tx.status);
    const isPending = PENDING_STATUSES.has(tx.status);
    if (!isSettled && !isPending) continue;

    if (tx.direction === "out") {
      if (isSettled) paidExpensesPaise += paise;
      else pendingPayablesPaise += paise;

      const catKey = tx.category.trim() || "Other";
      const cur = expenseByCategory.get(catKey) ?? {
        paidPaise: 0,
        pendingPaise: 0,
      };
      if (isSettled) cur.paidPaise += paise;
      else cur.pendingPaise += paise;
      expenseByCategory.set(catKey, cur);
    } else {
      if (isSettled) receivedIncomePaise += paise;
      else pendingReceivablesPaise += paise;
    }
  }

  let totalBudgetPaise = 0;
  let totalBudgetCommittedPaise = 0;

  const budgetRows: PropertyBudgetVsActualRow[] = params.budgets.map((b) => {
    const budgetPaise = toPaise(b.budgetAmount);
    const catStats = expenseByCategory.get(b.category.trim()) ?? {
      paidPaise: 0,
      pendingPaise: 0,
    };
    const committedPaise = catStats.paidPaise + catStats.pendingPaise;
    const remainingPaise = budgetPaise - committedPaise;
    const utilizationPct =
      budgetPaise > 0
        ? Math.round((committedPaise / budgetPaise) * 100)
        : 0;

    totalBudgetPaise += budgetPaise;
    totalBudgetCommittedPaise += committedPaise;

    return {
      category: b.category,
      budgetAmount: fromPaise(budgetPaise),
      paidAmount: fromPaise(catStats.paidPaise),
      pendingAmount: fromPaise(catStats.pendingPaise),
      committedAmount: fromPaise(committedPaise),
      remainingAmount: fromPaise(remainingPaise),
      utilizationPct,
      overBudget: remainingPaise < 0,
    };
  });

  return {
    totalRecordedExpenses: fromPaise(paidExpensesPaise + pendingPayablesPaise),
    paidExpenses: fromPaise(paidExpensesPaise),
    pendingPayables: fromPaise(pendingPayablesPaise),
    totalRecordedIncome: fromPaise(receivedIncomePaise + pendingReceivablesPaise),
    receivedIncome: fromPaise(receivedIncomePaise),
    pendingReceivables: fromPaise(pendingReceivablesPaise),
    netCashFlow: fromPaise(receivedIncomePaise - paidExpensesPaise),
    totalBudget: fromPaise(totalBudgetPaise),
    totalBudgetCommitted: fromPaise(totalBudgetCommittedPaise),
    totalBudgetRemaining: fromPaise(
      totalBudgetPaise - totalBudgetCommittedPaise,
    ),
    budgetRows,
  };
}
