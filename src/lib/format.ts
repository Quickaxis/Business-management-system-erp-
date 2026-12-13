function normalizeFractionDigits(
  value: number | undefined,
  fallback: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const int = Math.trunc(value);
  if (int < 0) return 0;
  if (int > 20) return 20;
  return int;
}

/**
 * Creates an en-IN INR Intl.NumberFormat that always specifies both
 * minimumFractionDigits and maximumFractionDigits (with min <= max)
 * so older V8 / Chrome 78 WebViews never throw RangeError when max < 2.
 */
export function createSafeInrFormatter(options?: {
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
}): Intl.NumberFormat {
  const maxDigits = normalizeFractionDigits(options?.maximumFractionDigits, 0);
  const rawMin = normalizeFractionDigits(options?.minimumFractionDigits, 0);
  const minDigits = Math.min(rawMin, maxDigits);
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: minDigits,
    maximumFractionDigits: maxDigits,
  });
}

const inrFormatter = createSafeInrFormatter({
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

/**
 * Formats an amount in INR with Indian numbering grouping (e.g. ₹12,45,000).
 */
export function formatCurrency(amount: number): string {
  if (!Number.isFinite(amount)) return inrFormatter.format(0);
  return inrFormatter.format(amount);
}

/**
 * Formats an amount in INR with explicit validated precision.
 */
export function formatCurrencyWithPrecision(
  amount: number,
  options?: { minimumFractionDigits?: number; maximumFractionDigits?: number },
): string {
  const formatter = createSafeInrFormatter(options);
  if (!Number.isFinite(amount)) return formatter.format(0);
  return formatter.format(amount);
}

/**
 * Formats a percentage safely for Chrome 78+ WebViews.
 */
export function formatPercentage(value: number, fractionDigits = 0): string {
  const digits = normalizeFractionDigits(fractionDigits, 0);
  const safeValue = Number.isFinite(value) ? value : 0;
  return `${new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(safeValue)}%`;
}

/**
 * Formats large INR values into compact labels for charts and mobile KPI cards.
 */
export function formatCompactCurrency(amount: number): string {
  const abs = Math.abs(amount);
  const sign = amount < 0 ? "-" : "";

  if (abs >= 1_00_00_000) {
    return `${sign}₹${(abs / 1_00_00_000).toFixed(2)}Cr`;
  }
  if (abs >= 1_00_000) {
    return `${sign}₹${(abs / 1_00_000).toFixed(2)}L`;
  }
  if (abs >= 1_000) {
    return `${sign}₹${(abs / 1_000).toFixed(1)}k`;
  }
  return `${sign}₹${abs}`;
}

/**
 * Returns a contextual greeting based on the hour of the day.
 */
export function getGreeting(hour: number): string {
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

/**
 * Formats a Date into a crisp command-centre header string.
 */
export function formatHeaderDate(date: Date): string {
  return new Intl.DateTimeFormat("en-IN", {
    weekday: "long",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

/**
 * Formats an ISO string or Date into a short readable Indian date (e.g. 9 Dec 2026).
 */
export function formatDate(value: string | Date): string {
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

