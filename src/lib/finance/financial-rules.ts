import type {
  DateRangePreset,
  PaymentStatus,
  TransactionRecord,
} from "../../types/workspace";

/**
 * Completed payment statuses that count toward actual cash flow, reports,
 * person/project totals, and payment obligation settlement.
 */
export const SETTLED_PAYMENT_STATUSES = [
  "recorded",
  "proof_attached",
  "reconciled",
] as const satisfies readonly PaymentStatus[];

/**
 * In-flight / unsettled payment statuses tracked separately as pending payments
 * and excluded from actual completed cash-flow totals.
 */
export const PENDING_PAYMENT_STATUSES = [
  "pending",
  "initiated",
] as const satisfies readonly PaymentStatus[];

const SETTLED_SET = new Set<string>(SETTLED_PAYMENT_STATUSES);
const PENDING_SET = new Set<string>(PENDING_PAYMENT_STATUSES);

export function isSettledPaymentStatus(status: string): boolean {
  return SETTLED_SET.has(status);
}

export function isPendingPaymentStatus(status: string): boolean {
  return PENDING_SET.has(status);
}

/**
 * Converts a decimal numeric amount or string into exact integer paise to prevent
 * IEEE-754 floating-point drift across multi-row INR sums.
 */
export function toPaise(amount: number | string | null | undefined): number {
  if (amount === null || amount === undefined || amount === "") return 0;
  if (typeof amount === "number") {
    if (!Number.isFinite(amount)) return 0;
    return Math.round(amount * 100);
  }
  const normalized = amount.trim();
  if (!normalized) return 0;
  const negative = normalized.startsWith("-");
  const unsigned = negative ? normalized.slice(1) : normalized;
  const [wholePart = "0", fracPart = ""] = unsigned.split(".");
  const wholeDigits = wholePart.replace(/\D/g, "") || "0";
  const paddedFrac = `${fracPart.replace(/\D/g, "")}00`.slice(0, 2);
  const paise = Number(wholeDigits) * 100 + Number(paddedFrac);
  if (!Number.isFinite(paise)) return 0;
  return negative ? -paise : paise;
}

export function fromPaise(paise: number): number {
  return Math.round(paise) / 100;
}

export interface TransactionStatusSummary {
  actualIn: number;
  actualOut: number;
  netCashFlow: number;
  pendingIn: number;
  pendingOut: number;
  pendingCount: number;
  cancelledCount: number;
  settledCount: number;
  lastSettledAt: string | null;
}

/**
 * Aggregates transactions strictly according to Business OS financial status rules:
 * - Actual Money In/Out: recorded, proof_attached, reconciled only
 * - Pending Payments: pending, initiated only (tracked separately)
 * - Cancelled: excluded from all financial & pending totals
 */
export function summarizeTransactions(
  rows: ReadonlyArray<{
    direction: "in" | "out";
    amount: number | string;
    status: string;
    transactionDate?: string;
    workspaceId?: string;
  }>,
  scopedWorkspaceIds?: ReadonlySet<string>,
): TransactionStatusSummary {
  let actualInPaise = 0;
  let actualOutPaise = 0;
  let pendingInPaise = 0;
  let pendingOutPaise = 0;
  let pendingCount = 0;
  let cancelledCount = 0;
  let settledCount = 0;
  let lastSettledAt: string | null = null;

  for (const row of rows) {
    if (
      scopedWorkspaceIds &&
      row.workspaceId &&
      !scopedWorkspaceIds.has(row.workspaceId)
    ) {
      continue;
    }

    const paise = toPaise(row.amount);
    if (isSettledPaymentStatus(row.status)) {
      settledCount += 1;
      if (row.direction === "in") actualInPaise += paise;
      else actualOutPaise += paise;

      if (
        row.transactionDate &&
        (!lastSettledAt || row.transactionDate > lastSettledAt)
      ) {
        lastSettledAt = row.transactionDate;
      }
    } else if (isPendingPaymentStatus(row.status)) {
      pendingCount += 1;
      if (row.direction === "in") pendingInPaise += paise;
      else pendingOutPaise += paise;
    } else if (row.status === "cancelled") {
      cancelledCount += 1;
    }
  }

  return {
    actualIn: fromPaise(actualInPaise),
    actualOut: fromPaise(actualOutPaise),
    netCashFlow: fromPaise(actualInPaise - actualOutPaise),
    pendingIn: fromPaise(pendingInPaise),
    pendingOut: fromPaise(pendingOutPaise),
    pendingCount,
    cancelledCount,
    settledCount,
    lastSettledAt,
  };
}

function parseCalendarDate(
  raw: string,
  endOfDay: boolean,
): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]) - 1;
    const day = Number(match[3]);
    const d = endOfDay
      ? new Date(year, month, day, 23, 59, 59, 999)
      : new Date(year, month, day, 0, 0, 0, 0);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  if (endOfDay) parsed.setHours(23, 59, 59, 999);
  else parsed.setHours(0, 0, 0, 0);
  return parsed;
}

export function resolveDateBounds(
  preset: DateRangePreset,
  customFrom?: string,
  customTo?: string,
  referenceDate: Date = new Date(),
): {
  fromIso: string;
  toIso: string;
  prevFromIso: string;
  prevToIso: string;
  label: string;
} {
  const startOfToday = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate(),
    0,
    0,
    0,
    0,
  );
  const endOfToday = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate(),
    23,
    59,
    59,
    999,
  );

  if (preset === "today") {
    const prevStart = new Date(startOfToday);
    prevStart.setDate(prevStart.getDate() - 1);
    const prevEnd = new Date(endOfToday);
    prevEnd.setDate(prevEnd.getDate() - 1);
    return {
      fromIso: startOfToday.toISOString(),
      toIso: endOfToday.toISOString(),
      prevFromIso: prevStart.toISOString(),
      prevToIso: prevEnd.toISOString(),
      label: "Today",
    };
  }

  if (preset === "week") {
    const day = startOfToday.getDay();
    const diffToMon = day === 0 ? 6 : day - 1;
    const weekStart = new Date(startOfToday);
    weekStart.setDate(weekStart.getDate() - diffToMon);
    const prevStart = new Date(weekStart);
    prevStart.setDate(prevStart.getDate() - 7);
    const prevEnd = new Date(weekStart.getTime() - 1);
    return {
      fromIso: weekStart.toISOString(),
      toIso: endOfToday.toISOString(),
      prevFromIso: prevStart.toISOString(),
      prevToIso: prevEnd.toISOString(),
      label: "This Week",
    };
  }

  if (preset === "last_month") {
    const start = new Date(
      referenceDate.getFullYear(),
      referenceDate.getMonth() - 1,
      1,
    );
    const end = new Date(
      referenceDate.getFullYear(),
      referenceDate.getMonth(),
      0,
      23,
      59,
      59,
      999,
    );
    const prevStart = new Date(
      referenceDate.getFullYear(),
      referenceDate.getMonth() - 2,
      1,
    );
    const prevEnd = new Date(
      referenceDate.getFullYear(),
      referenceDate.getMonth() - 1,
      0,
      23,
      59,
      59,
      999,
    );
    return {
      fromIso: start.toISOString(),
      toIso: end.toISOString(),
      prevFromIso: prevStart.toISOString(),
      prevToIso: prevEnd.toISOString(),
      label: "Last Month",
    };
  }

  if (preset === "year") {
    const start = new Date(referenceDate.getFullYear(), 0, 1);
    const prevStart = new Date(referenceDate.getFullYear() - 1, 0, 1);
    const prevEnd = new Date(
      referenceDate.getFullYear() - 1,
      11,
      31,
      23,
      59,
      59,
      999,
    );
    return {
      fromIso: start.toISOString(),
      toIso: endOfToday.toISOString(),
      prevFromIso: prevStart.toISOString(),
      prevToIso: prevEnd.toISOString(),
      label: "This Year",
    };
  }

  if (preset === "custom" && customFrom && customTo) {
    let fromD = parseCalendarDate(customFrom, false);
    let toD = parseCalendarDate(customTo, true);
    if (fromD && toD) {
      if (fromD.getTime() > toD.getTime()) {
        const normalizedFrom = parseCalendarDate(customTo, false)!;
        const normalizedTo = parseCalendarDate(customFrom, true)!;
        fromD = normalizedFrom;
        toD = normalizedTo;
      }
      const span = Math.max(1, toD.getTime() - fromD.getTime());
      const prevEnd = new Date(fromD.getTime() - 1);
      const prevStart = new Date(prevEnd.getTime() - span);
      return {
        fromIso: fromD.toISOString(),
        toIso: toD.toISOString(),
        prevFromIso: prevStart.toISOString(),
        prevToIso: prevEnd.toISOString(),
        label: "Custom Range",
      };
    }
  }

  const monthStart = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    1,
  );
  const prevStart = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth() - 1,
    1,
  );
  const prevEnd = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    0,
    23,
    59,
    59,
    999,
  );
  return {
    fromIso: monthStart.toISOString(),
    toIso: endOfToday.toISOString(),
    prevFromIso: prevStart.toISOString(),
    prevToIso: prevEnd.toISOString(),
    label: "This Month",
  };
}

export function formatTransactionStatusLabel(status: TransactionRecord["status"]): string {
  switch (status) {
    case "recorded":
      return "Recorded";
    case "proof_attached":
      return "Proof Attached";
    case "reconciled":
      return "Reconciled";
    case "pending":
      return "Pending Payment";
    case "initiated":
      return "Initiated (Pending)";
    case "cancelled":
      return "Cancelled";
  }
}

