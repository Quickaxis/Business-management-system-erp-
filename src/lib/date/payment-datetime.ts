const IST_TIME_ZONE = "Asia/Kolkata";

export interface ParsedPaymentDateTime {
  /** Calendar date in YYYY-MM-DD (IST when timestamp has time, or literal date for date-only). */
  dateYmd: string;
  /** Formatted date like "01 Dec 2026". */
  dateLabel: string;
  /** Formatted time like "10:03 PM", or null when no explicit time exists. */
  timeLabel: string | null;
  /** Combined display like "01 Dec 2026, 10:03 PM" or "01 Dec 2026". */
  dateTimeLabel: string;
  /** 24h HH:MM in IST when time exists, or null. */
  time24: string | null;
}

const MONTH_ABBR = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function formatYmdToLabel(ymd: string): string {
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return ymd;
  const year = m[1];
  const monthIdx = Number(m[2]) - 1;
  const day = m[3];
  const monthName = MONTH_ABBR[monthIdx] ?? m[2];
  return `${day} ${monthName} ${year}`;
}

/**
 * Parses a human time string like "10:03 PM", "10:03pm", "22:03", "00:00", "12:00 PM"
 * into 24-hour { hours, minutes } or null if unparseable.
 */
export function parseTimeStringTo24h(
  rawTime: string | null | undefined,
): { hours: number; minutes: number } | null {
  if (!rawTime) return null;
  const clean = rawTime.trim();
  if (!clean) return null;

  const ampmMatch = clean.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/i);
  if (ampmMatch) {
    let hours = Number(ampmMatch[1]);
    const minutes = Number(ampmMatch[2]);
    const meridiem = ampmMatch[3].toUpperCase();
    if (hours < 1 || hours > 12 || minutes < 0 || minutes > 59) return null;
    if (meridiem === "AM") {
      if (hours === 12) hours = 0;
    } else if (hours !== 12) {
      hours += 12;
    }
    return { hours, minutes };
  }

  const h24Match = clean.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (h24Match) {
    const hours = Number(h24Match[1]);
    const minutes = Number(h24Match[2]);
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
    return { hours, minutes };
  }

  return null;
}

export function format24hTo12h(hours: number, minutes: number): string {
  const meridiem = hours >= 12 ? "PM" : "AM";
  const h12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${String(h12).padStart(2, "0")}:${String(minutes).padStart(2, "0")} ${meridiem}`;
}

/**
 * Extracts a legacy "Time: 10:03 PM" value from AI-generated transaction notes
 * without mutating the underlying record.
 */
export function extractTimeFromLegacyNotes(
  notes: string | null | undefined,
): { hours: number; minutes: number; label: string } | null {
  if (!notes) return null;
  const match = notes.match(
    /(?:^|[·|\n]\s*)Time:\s*([0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?(?:\s*(?:AM|PM))?)/i,
  );
  if (!match) return null;
  const parsed = parseTimeStringTo24h(match[1]);
  if (!parsed) return null;
  return {
    ...parsed,
    label: format24hTo12h(parsed.hours, parsed.minutes),
  };
}

/**
 * Combines a calendar date (YYYY-MM-DD) and optional extracted time string into
 * an offset-aware IST timestamp ("YYYY-MM-DDTHH:MM:00+05:30") when time is present,
 * or preserves the date-only string ("YYYY-MM-DD") when time is absent.
 */
export function combineIstDateAndTime(
  dateYmd: string,
  timeStr?: string | null,
): string {
  const cleanDate = dateYmd.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
    return dateYmd;
  }
  const parsedTime = parseTimeStringTo24h(timeStr);
  if (!parsedTime) {
    return cleanDate;
  }
  const hh = String(parsedTime.hours).padStart(2, "0");
  const mm = String(parsedTime.minutes).padStart(2, "0");
  return `${cleanDate}T${hh}:${mm}:00+05:30`;
}

/**
 * Normalizes a transactionDate input for Postgres timestamptz storage:
 * - Date-only "YYYY-MM-DD" is stored as UTC midnight ("YYYY-MM-DDT00:00:00.000Z")
 *   as our date-only sentinel (never shifted to 05:30 AM on display).
 * - Offset-aware timestamps (e.g. "+05:30" or "Z") are preserved cleanly as ISO UTC.
 */
export function normalizeTransactionDateForStorage(raw: string): string {
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T00:00:00.000Z`;
  }
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString();
  }
  return trimmed;
}

function isUtcMidnightSentinel(iso: string): string | null {
  const m = iso
    .trim()
    .match(/^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.000)?(?:Z|\+00:00|-00:00)$/i);
  return m ? m[1] : null;
}

function getIstParts(date: Date): {
  ymd: string;
  hours: number;
  minutes: number;
} {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: IST_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);

  const get = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "";
  const year = get("year");
  const month = get("month");
  const day = get("day");
  let hours = Number(get("hour"));
  if (hours === 24) hours = 0;
  const minutes = Number(get("minute"));
  return {
    ymd: `${year}-${month}-${day}`,
    hours,
    minutes,
  };
}

/**
 * Resolves a transaction's stored date/timestamp (plus optional legacy notes)
 * into consistent Asia/Kolkata date & time display fields.
 */
export function parsePaymentDateTime(
  rawIso: string | null | undefined,
  legacyNotes?: string | null,
): ParsedPaymentDateTime {
  const trimmed = rawIso?.trim() ?? "";
  if (!trimmed) {
    return {
      dateYmd: "",
      dateLabel: "—",
      timeLabel: null,
      dateTimeLabel: "—",
      time24: null,
    };
  }

  const legacyTime = extractTimeFromLegacyNotes(legacyNotes);

  // 1. Literal date-only "YYYY-MM-DD"
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const dateLabel = formatYmdToLabel(trimmed);
    if (legacyTime) {
      return {
        dateYmd: trimmed,
        dateLabel,
        timeLabel: legacyTime.label,
        dateTimeLabel: `${dateLabel}, ${legacyTime.label}`,
        time24: `${String(legacyTime.hours).padStart(2, "0")}:${String(legacyTime.minutes).padStart(2, "0")}`,
      };
    }
    return {
      dateYmd: trimmed,
      dateLabel,
      timeLabel: null,
      dateTimeLabel: dateLabel,
      time24: null,
    };
  }

  // 2. Date-only UTC midnight sentinel ("YYYY-MM-DDT00:00:00.000Z" / "+00:00")
  const sentinelDate = isUtcMidnightSentinel(trimmed);
  if (sentinelDate) {
    const dateLabel = formatYmdToLabel(sentinelDate);
    if (legacyTime) {
      return {
        dateYmd: sentinelDate,
        dateLabel,
        timeLabel: legacyTime.label,
        dateTimeLabel: `${dateLabel}, ${legacyTime.label}`,
        time24: `${String(legacyTime.hours).padStart(2, "0")}:${String(legacyTime.minutes).padStart(2, "0")}`,
      };
    }
    return {
      dateYmd: sentinelDate,
      dateLabel,
      timeLabel: null,
      dateTimeLabel: dateLabel,
      time24: null,
    };
  }

  // 3. Explicit timestamp (UTC or offset-aware like +05:30)
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    const fallbackYmd = trimmed.slice(0, 10);
    const dateLabel = formatYmdToLabel(fallbackYmd);
    return {
      dateYmd: fallbackYmd,
      dateLabel,
      timeLabel: null,
      dateTimeLabel: dateLabel,
      time24: null,
    };
  }

  const ist = getIstParts(parsed);
  const dateLabel = formatYmdToLabel(ist.ymd);
  const timeLabel = format24hTo12h(ist.hours, ist.minutes);
  const time24 = `${String(ist.hours).padStart(2, "0")}:${String(ist.minutes).padStart(2, "0")}`;

  return {
    dateYmd: ist.ymd,
    dateLabel,
    timeLabel,
    dateTimeLabel: `${dateLabel}, ${timeLabel}`,
    time24,
  };
}

export function formatPaymentDateOnly(
  rawIso: string | null | undefined,
  legacyNotes?: string | null,
): string {
  return parsePaymentDateTime(rawIso, legacyNotes).dateLabel;
}

export function formatPaymentDateTime(
  rawIso: string | null | undefined,
  legacyNotes?: string | null,
): string {
  return parsePaymentDateTime(rawIso, legacyNotes).dateTimeLabel;
}

export function toIstDateInputValue(
  rawIso: string | null | undefined,
): string {
  return parsePaymentDateTime(rawIso).dateYmd;
}

