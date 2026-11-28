import type {
  ComparisonMode,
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

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function getIstCalendarParts(date: Date): {
  year: number;
  month: number; // 1-based
  day: number;
  dayOfWeek: number; // 0 = Sun .. 6 = Sat
} {
  const istShifted = new Date(date.getTime() + IST_OFFSET_MS);
  return {
    year: istShifted.getUTCFullYear(),
    month: istShifted.getUTCMonth() + 1,
    day: istShifted.getUTCDate(),
    dayOfWeek: istShifted.getUTCDay(),
  };
}

function makeIstDayBoundary(
  year: number,
  month1Based: number,
  day: number,
  endOfDay: boolean,
): Date {
  // Normalize overflow/underflow days (e.g. month - 1 or day = 0) safely via Date.UTC
  const base = new Date(Date.UTC(year, month1Based - 1, day));
  const y = base.getUTCFullYear();
  const m = base.getUTCMonth();
  const d = base.getUTCDate();
  const utcMs = Date.UTC(
    y,
    m,
    d,
    endOfDay ? 23 : 0,
    endOfDay ? 59 : 0,
    endOfDay ? 59 : 0,
    endOfDay ? 999 : 0,
  ) - IST_OFFSET_MS;
  return new Date(utcMs);
}

function parseCalendarDate(
  raw: string,
  endOfDay: boolean,
): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      return null;
    }
    return makeIstDayBoundary(year, month, day, endOfDay);
  }

  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  const parts = getIstCalendarParts(parsed);
  return makeIstDayBoundary(parts.year, parts.month, parts.day, endOfDay);
}

export function resolveDateBounds(
  preset: DateRangePreset,
  customFrom?: string,
  customTo?: string,
  referenceDate: Date = new Date(),
  compareMode: ComparisonMode = "previous_period",
): {
  fromIso: string;
  toIso: string;
  prevFromIso: string;
  prevToIso: string;
  label: string;
  compareLabel: string;
} {
  const ist = getIstCalendarParts(referenceDate);
  const startOfToday = makeIstDayBoundary(ist.year, ist.month, ist.day, false);
  const endOfToday = makeIstDayBoundary(ist.year, ist.month, ist.day, true);

  let fromD: Date;
  let toD: Date;
  let defaultPrevFrom: Date;
  let defaultPrevTo: Date;
  let label: string;

  if (preset === "today") {
    fromD = startOfToday;
    toD = endOfToday;
    defaultPrevFrom = makeIstDayBoundary(ist.year, ist.month, ist.day - 1, false);
    defaultPrevTo = makeIstDayBoundary(ist.year, ist.month, ist.day - 1, true);
    label = "Today";
  } else if (preset === "week") {
    const diffToMon = ist.dayOfWeek === 0 ? 6 : ist.dayOfWeek - 1;
    fromD = makeIstDayBoundary(ist.year, ist.month, ist.day - diffToMon, false);
    toD = endOfToday;
    defaultPrevFrom = makeIstDayBoundary(
      ist.year,
      ist.month,
      ist.day - diffToMon - 7,
      false,
    );
    defaultPrevTo = makeIstDayBoundary(
      ist.year,
      ist.month,
      ist.day - diffToMon - 1,
      true,
    );
    label = "This Week";
  } else if (preset === "last_month") {
    fromD = makeIstDayBoundary(ist.year, ist.month - 1, 1, false);
    toD = makeIstDayBoundary(ist.year, ist.month, 0, true);
    defaultPrevFrom = makeIstDayBoundary(ist.year, ist.month - 2, 1, false);
    defaultPrevTo = makeIstDayBoundary(ist.year, ist.month - 1, 0, true);
    label = "Last Month";
  } else if (preset === "quarter") {
    const qStartMonth = Math.floor((ist.month - 1) / 3) * 3 + 1;
    fromD = makeIstDayBoundary(ist.year, qStartMonth, 1, false);
    toD = endOfToday;
    defaultPrevFrom = makeIstDayBoundary(ist.year, qStartMonth - 3, 1, false);
    defaultPrevTo = makeIstDayBoundary(ist.year, qStartMonth, 0, true);
    label = "This Quarter";
  } else if (preset === "year") {
    fromD = makeIstDayBoundary(ist.year, 1, 1, false);
    toD = endOfToday;
    defaultPrevFrom = makeIstDayBoundary(ist.year - 1, 1, 1, false);
    defaultPrevTo = makeIstDayBoundary(ist.year - 1, 12, 31, true);
    label = "This Year";
  } else if (preset === "custom" && customFrom && customTo) {
    const parsedFrom = parseCalendarDate(customFrom, false);
    const parsedTo = parseCalendarDate(customTo, true);
    if (parsedFrom && parsedTo) {
      if (parsedFrom.getTime() > parsedTo.getTime()) {
        fromD = parseCalendarDate(customTo, false)!;
        toD = parseCalendarDate(customFrom, true)!;
      } else {
        fromD = parsedFrom;
        toD = parsedTo;
      }
      const span = Math.max(1, toD.getTime() - fromD.getTime());
      defaultPrevTo = new Date(fromD.getTime() - 1);
      defaultPrevFrom = new Date(defaultPrevTo.getTime() - span);
      label = "Custom Range";
    } else {
      fromD = makeIstDayBoundary(ist.year, ist.month, 1, false);
      toD = endOfToday;
      defaultPrevFrom = makeIstDayBoundary(ist.year, ist.month - 1, 1, false);
      defaultPrevTo = makeIstDayBoundary(ist.year, ist.month, 0, true);
      label = "This Month";
    }
  } else {
    fromD = makeIstDayBoundary(ist.year, ist.month, 1, false);
    toD = endOfToday;
    defaultPrevFrom = makeIstDayBoundary(ist.year, ist.month - 1, 1, false);
    defaultPrevTo = makeIstDayBoundary(ist.year, ist.month, 0, true);
    label = "This Month";
  }

  let prevFrom = defaultPrevFrom;
  let prevTo = defaultPrevTo;
  let compareLabel = "vs Prior Period";

  if (compareMode === "previous_month") {
    const fromParts = getIstCalendarParts(fromD);
    const toParts = getIstCalendarParts(toD);
    prevFrom = makeIstDayBoundary(
      fromParts.year,
      fromParts.month - 1,
      fromParts.day,
      false,
    );
    prevTo = makeIstDayBoundary(
      toParts.year,
      toParts.month - 1,
      toParts.day,
      true,
    );
    compareLabel = "vs Previous Month";
  } else if (compareMode === "previous_year") {
    const fromParts = getIstCalendarParts(fromD);
    const toParts = getIstCalendarParts(toD);
    prevFrom = makeIstDayBoundary(
      fromParts.year - 1,
      fromParts.month,
      fromParts.day,
      false,
    );
    prevTo = makeIstDayBoundary(
      toParts.year - 1,
      toParts.month,
      toParts.day,
      true,
    );
    compareLabel = "vs Previous Year";
  }

  return {
    fromIso: fromD.toISOString(),
    toIso: toD.toISOString(),
    prevFromIso: prevFrom.toISOString(),
    prevToIso: prevTo.toISOString(),
    label,
    compareLabel,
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

