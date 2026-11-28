export type RecurringFrequency =
  | "daily"
  | "weekly"
  | "monthly"
  | "quarterly"
  | "yearly"
  | "custom";

export type RecurringCustomUnit = "days" | "weeks" | "months" | "years";
export type RecurringExecutionMode = "auto" | "review";
export type RecurringScheduleStatus =
  | "active"
  | "paused"
  | "completed"
  | "cancelled";

export const RECURRING_FREQUENCIES: readonly RecurringFrequency[] = [
  "daily",
  "weekly",
  "monthly",
  "quarterly",
  "yearly",
  "custom",
];

export const RECURRING_CUSTOM_UNITS: readonly RecurringCustomUnit[] = [
  "days",
  "weeks",
  "months",
  "years",
];

export const RECURRING_FREQUENCY_LABELS: Record<RecurringFrequency, string> = {
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
  quarterly: "Quarterly",
  yearly: "Yearly",
  custom: "Custom",
};

const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface CalendarYmd {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
}

export function getDaysInCalendarMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function parseStrictCalendarYmd(raw: string): CalendarYmd | null {
  const m = YMD_RE.exec(raw.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  const maxDay = getDaysInCalendarMonth(year, month);
  if (day > maxDay) return null;
  return { year, month, day };
}

export function formatCalendarYmd(ymd: CalendarYmd): string {
  return `${String(ymd.year).padStart(4, "0")}-${String(ymd.month).padStart(2, "0")}-${String(ymd.day).padStart(2, "0")}`;
}

/**
 * Returns today's calendar date in Asia/Kolkata (`YYYY-MM-DD`) cleanly without local TZ drift.
 */
export function getTodayIstYmd(referenceDate: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(referenceDate);
}

/**
 * Computes the next valid calendar occurrence date (`YYYY-MM-DD`),
 * clamping month-end anchor days (e.g. Jan 31 -> Feb 28 -> Mar 31; Feb 29 -> Feb 28 -> Feb 29).
 */
export function computeNextOccurrenceYmd({
  anchorDay,
  currentDateYmd,
  frequency,
  customInterval = 1,
  customUnit = "months",
}: {
  anchorDay: number;
  currentDateYmd: string;
  frequency: RecurringFrequency;
  customInterval?: number;
  customUnit?: RecurringCustomUnit;
}): string {
  const parsed = parseStrictCalendarYmd(currentDateYmd);
  if (!parsed) {
    throw new Error(`Invalid occurrence date "${currentDateYmd}".`);
  }

  const interval = Math.max(1, Math.floor(customInterval));
  let daysToAdd = 0;
  let monthsToAdd = 0;

  switch (frequency) {
    case "daily":
      daysToAdd = 1;
      break;
    case "weekly":
      daysToAdd = 7;
      break;
    case "monthly":
      monthsToAdd = 1;
      break;
    case "quarterly":
      monthsToAdd = 3;
      break;
    case "yearly":
      monthsToAdd = 12;
      break;
    case "custom":
      if (customUnit === "days") daysToAdd = interval;
      else if (customUnit === "weeks") daysToAdd = interval * 7;
      else if (customUnit === "years") monthsToAdd = interval * 12;
      else monthsToAdd = interval;
      break;
  }

  if (daysToAdd > 0) {
    const dt = new Date(
      Date.UTC(parsed.year, parsed.month - 1, parsed.day + daysToAdd),
    );
    return formatCalendarYmd({
      year: dt.getUTCFullYear(),
      month: dt.getUTCMonth() + 1,
      day: dt.getUTCDate(),
    });
  }

  const totalMonths = parsed.year * 12 + (parsed.month - 1) + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  const maxDayInTargetMonth = getDaysInCalendarMonth(targetYear, targetMonth);
  const safeAnchor = Math.min(31, Math.max(1, Math.floor(anchorDay)));

  return formatCalendarYmd({
    year: targetYear,
    month: targetMonth,
    day: Math.min(safeAnchor, maxDayInTargetMonth),
  });
}

/**
 * Evaluates whether a schedule may execute a due occurrence or skip step cleanly.
 */
export function evaluateRecurringExecutionGuard({
  status,
  nextRunDate,
  endDate,
  operation,
  asOfDateYmd,
  processedDates,
}: {
  status: RecurringScheduleStatus;
  nextRunDate: string | null;
  endDate: string | null;
  operation: "generate" | "skip";
  asOfDateYmd: string;
  processedDates?: ReadonlySet<string>;
}): { ok: boolean; reason?: string } {
  if (status !== "active") {
    return {
      ok: false,
      reason: `Schedule is ${status}; only active schedules can be processed.`,
    };
  }
  if (!nextRunDate) {
    return { ok: false, reason: "Schedule has no remaining scheduled date." };
  }
  if (endDate && nextRunDate > endDate) {
    return { ok: false, reason: "Scheduled date is past the end date." };
  }
  if (operation === "generate" && nextRunDate > asOfDateYmd) {
    return {
      ok: false,
      reason: `Next occurrence (${nextRunDate}) is not due yet.`,
    };
  }
  if (processedDates?.has(nextRunDate)) {
    return {
      ok: false,
      reason: `Occurrence ${nextRunDate} was already recorded (duplicate prevented).`,
    };
  }
  return { ok: true };
}

export function formatRecurringFrequencyLabel(
  frequency: RecurringFrequency,
  customInterval: number,
  customUnit: RecurringCustomUnit,
): string {
  if (frequency !== "custom") {
    return RECURRING_FREQUENCY_LABELS[frequency];
  }
  const unitSingular = customUnit.replace(/s$/, "");
  const label = customInterval === 1 ? unitSingular : customUnit;
  return `Every ${customInterval} ${label}`;
}

