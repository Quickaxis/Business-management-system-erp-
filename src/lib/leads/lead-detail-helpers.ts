import { formatCurrency } from "../format.ts";
import {
  extractCanonicalLocations,
  isLocationSupportedByTranscript,
  isPropertyTypeTerm,
} from "./real-estate-vocabulary.ts";
import type { LeadRecord } from "@/types/workspace";

export type VisitScheduleStatus =
  | "Planned"
  | "Completed"
  | "Pending"
  | "Not Scheduled";

export interface ScheduleEntry {
  key: "office_visit" | "site_visit" | "next_follow_up" | "meeting" | "booking";
  label: string;
  dateLabel: string | null;
  timeLabel: string | null;
  detailLabel: string | null;
  status: VisitScheduleStatus;
}

export interface NextActionSummary {
  compactLabel: string;
  headline: string;
  detail: string;
  isSuggestedOnly: boolean;
}

export function formatDateOnlyIst(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!m) return isoDate;
  const dt = new Date(
    Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 6, 0, 0),
  );
  return dt.toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function formatIsoTimestampDate(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function toIstYmd(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso.slice(0, 10);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(dt);
}

function normalizeScheduleStatus(
  rawStatus: string | null | undefined,
  hasDate: boolean,
): VisitScheduleStatus {
  if (
    rawStatus === "Planned" ||
    rawStatus === "Completed" ||
    rawStatus === "Pending" ||
    rawStatus === "Not Scheduled"
  ) {
    return rawStatus;
  }
  return hasDate ? "Planned" : "Not Scheduled";
}

/**
 * Single canonical source of preferred locations across Left Sidebar, Customer
 * Requirements, Preferred Locations chips, Customer Notes, and AI Intelligence.
 */
export function extractPreferredLocationsList(lead: LeadRecord): string[] {
  const fromAi = lead.aiInsights?.preferred_locations;
  const rawList =
    Array.isArray(fromAi) && fromAi.length > 0
      ? extractCanonicalLocations({ rawLocations: fromAi }).locations
      : lead.location
        ? extractCanonicalLocations({ rawLocationString: lead.location }).locations
        : [];

  // If not manually confirmed by the user and we have the verbatim transcript,
  // exclude any hallucinated/fuzzy vocabulary entry not actually supported by transcript.
  const transcript = lead.aiInsights?.transcript?.trim() ?? "";
  if (transcript && !lead.aiInsights?.confirmed_by_user) {
    const supported = rawList.filter((loc) =>
      isLocationSupportedByTranscript(loc, transcript),
    );
    if (supported.length > 0) return supported;
  }

  return rawList;
}

/**
 * Ensures property types (e.g. "Residential Plot") never appear under Land Type & Legal.
 */
export function sanitizeLandTypeDisplay(lead: LeadRecord): string | null {
  const raw = lead.aiInsights?.land_type?.trim();
  if (!raw || isPropertyTypeTerm(raw)) return null;
  return raw;
}

/**
 * Formats exact budgets (e.g. ₹20,00,000) and budget ranges (e.g. ₹15–20 Lakhs)
 * consistently without hiding ranges behind an upper limit.
 */
export function formatLeadBudgetDisplay(lead: LeadRecord): string {
  const ai = lead.aiInsights;
  const minInr = ai?.budget_min_inr ?? null;
  const maxInr = ai?.budget_max_inr ?? null;

  if (
    minInr !== null &&
    maxInr !== null &&
    minInr > 0 &&
    maxInr > minInr
  ) {
    if (minInr % 100_000 === 0 && maxInr % 100_000 === 0) {
      return `₹${minInr / 100_000}–${maxInr / 100_000} Lakhs`;
    }
    return `${formatCurrency(minInr)} – ${formatCurrency(maxInr)}`;
  }

  const text = ai?.budget_text?.trim();
  if (text) {
    const lakhRange = /^.*?(\d+(?:\.\d+)?)\s*(?:to|-|–)\s*(\d+(?:\.\d+)?)\s*lakhs?.*$/i.exec(
      text,
    );
    if (lakhRange) {
      return `₹${lakhRange[1]}–${lakhRange[2]} Lakhs`;
    }
  }

  if (lead.budget !== null) {
    return formatCurrency(lead.budget);
  }
  return text || "Not specified";
}

/**
 * Returns the 3 primary Visit & Follow-up cards (Office Visit, Site Visit, Next Follow-up)
 * plus any extracted Meeting / Payment-Booking dates without inventing missing dates or times
 * or duplicating an Office Visit date as a Follow-up.
 */
export function extractVisitAndFollowUpSchedule(lead: LeadRecord): {
  primaryCards: ScheduleEntry[];
  additionalAppointments: ScheduleEntry[];
} {
  const ai = lead.aiInsights;

  const officeYmd = ai?.office_visit_date ?? null;
  const siteYmd = ai?.site_visit_date ?? null;

  let rawFollowUpYmd =
    ai?.suggested_follow_up_date ??
    (lead.nextFollowUpAt ? toIstYmd(lead.nextFollowUpAt) : null);

  // If the stored follow-up date matches office_visit_date or site_visit_date and no
  // distinct follow-up purpose/confirmation exists, do not duplicate the visit as Follow-up.
  const hasExplicitFollowUpMeta = Boolean(
    ai?.follow_up_purpose?.trim() || ai?.follow_up_status === "Completed",
  );
  if (
    rawFollowUpYmd &&
    (rawFollowUpYmd === officeYmd || rawFollowUpYmd === siteYmd) &&
    !hasExplicitFollowUpMeta
  ) {
    rawFollowUpYmd = null;
  }

  const followUpDateLabel = rawFollowUpYmd
    ? formatDateOnlyIst(rawFollowUpYmd)
    : null;

  const primaryCards: ScheduleEntry[] = [
    {
      key: "office_visit",
      label: "Office Visit",
      dateLabel: officeYmd ? formatDateOnlyIst(officeYmd) : null,
      timeLabel: ai?.office_visit_time?.trim() || null,
      detailLabel: ai?.office_visit_purpose?.trim() || null,
      status: normalizeScheduleStatus(
        ai?.office_visit_status,
        Boolean(officeYmd),
      ),
    },
    {
      key: "site_visit",
      label: "Site Visit",
      dateLabel: siteYmd ? formatDateOnlyIst(siteYmd) : null,
      timeLabel: ai?.site_visit_time?.trim() || null,
      detailLabel: ai?.site_visit_location?.trim() || null,
      status: normalizeScheduleStatus(ai?.site_visit_status, Boolean(siteYmd)),
    },
    {
      key: "next_follow_up",
      label: "Next Follow-up",
      dateLabel: followUpDateLabel,
      timeLabel: followUpDateLabel ? ai?.follow_up_time?.trim() || null : null,
      detailLabel: ai?.follow_up_purpose?.trim() || null,
      status: normalizeScheduleStatus(
        followUpDateLabel ? ai?.follow_up_status : "Not Scheduled",
        Boolean(followUpDateLabel),
      ),
    },
  ];

  const additionalAppointments: ScheduleEntry[] = [];
  if (ai?.meeting_date) {
    additionalAppointments.push({
      key: "meeting",
      label: "Meeting Date",
      dateLabel: formatDateOnlyIst(ai.meeting_date),
      timeLabel: ai.meeting_time?.trim() || null,
      detailLabel: null,
      status: "Planned",
    });
  }
  if (ai?.payment_or_booking_date) {
    additionalAppointments.push({
      key: "booking",
      label: "Payment / Booking",
      dateLabel: formatDateOnlyIst(ai.payment_or_booking_date),
      timeLabel: null,
      detailLabel: null,
      status: "Planned",
    });
  }

  return { primaryCards, additionalAppointments };
}

/**
 * Builds consistent, non-repetitive Customer Notes aligned with canonical locations
 * and budget display, without repeating the customer's name.
 */
export function extractStructuredCallNotes(lead: LeadRecord): string[] {
  const locations = extractPreferredLocationsList(lead);
  const budgetStr = formatLeadBudgetDisplay(lead);
  const propType =
    lead.interest ?? lead.aiInsights?.property_or_product_interest ?? null;
  const landType = sanitizeLandTypeDisplay(lead);

  const fromAi = lead.aiInsights?.structured_notes;
  if (Array.isArray(fromAi) && fromAi.length > 0) {
    const cleaned = fromAi
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((s) => !/^(customer\s*name|client\s*name|name)\s*:/i.test(s))
      .filter((s) => !/^customer\s+name\b/i.test(s))
      .filter(
        (s) =>
          !lead.leadName ||
          !s.toLowerCase().startsWith(lead.leadName.toLowerCase()),
      );

    // Replace any inconsistent location-list bullet with canonical location list
    const hasLocationBullet = cleaned.some((s) => /localit|location/i.test(s));
    if (locations.length > 0 && hasLocationBullet) {
      return cleaned.map((s) =>
        /localit|location/i.test(s)
          ? `Preferred locations: ${locations.join(", ")}.`
          : s,
      );
    }
    if (cleaned.length > 0) return cleaned;
  }

  const bullets: string[] = [];
  if (propType || budgetStr !== "Not specified") {
    bullets.push(
      `Looking for ${propType ?? "property"}${budgetStr !== "Not specified" ? ` with budget ${budgetStr}` : ""}.`,
    );
  }
  if (locations.length > 0) {
    bullets.push(`Preferred locations: ${locations.join(", ")}.`);
  }
  if (lead.aiInsights?.plot_or_flat_size) {
    bullets.push(`Size requirement: ${lead.aiInsights.plot_or_flat_size}.`);
  }
  if (landType) {
    bullets.push(`Legal / land type preference: ${landType}.`);
  }

  if (bullets.length > 0) return bullets;

  const raw = lead.requirements ?? lead.notes ?? "";
  if (!raw.trim()) return [];
  return raw
    .split(/\r?\n|·/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Generates an actionable, factual Next Action summary from actual lead data,
 * never presenting an AI-suggested action as a confirmed appointment.
 */
export function computeNextActionRecommendation(
  lead: LeadRecord,
): NextActionSummary {
  const ai = lead.aiInsights;
  const locations = extractPreferredLocationsList(lead);

  if (ai?.office_visit_date && ai.office_visit_status !== "Completed") {
    const when = `${formatDateOnlyIst(ai.office_visit_date)}${ai.office_visit_time ? ` (${ai.office_visit_time})` : ""}`;
    return {
      compactLabel: `Office visit ${formatDateOnlyIst(ai.office_visit_date)}`,
      headline: `Customer office visit on ${when}`,
      detail:
        ai.recommended_next_action ??
        (locations.length > 0
          ? `Prepare property options in ${locations.join(", ")} before the visit.`
          : "Prepare matching property options and documents before the office visit."),
      isSuggestedOnly: false,
    };
  }

  if (ai?.site_visit_date && ai.site_visit_status !== "Completed") {
    const when = `${formatDateOnlyIst(ai.site_visit_date)}${ai.site_visit_time ? ` (${ai.site_visit_time})` : ""}`;
    return {
      compactLabel: `Site visit ${formatDateOnlyIst(ai.site_visit_date)}`,
      headline: `Site visit on ${when}`,
      detail:
        ai.recommended_next_action ??
        "Confirm site location, road access, and availability with the customer.",
      isSuggestedOnly: false,
    };
  }

  if (ai?.recommended_next_action) {
    return {
      compactLabel: "Suggested follow-up",
      headline: ai.recommended_next_action,
      detail:
        locations.length > 0
          ? `Suggested next step based on inquiry for ${locations.join(", ")}.`
          : "Suggested next step from captured requirements (not yet a confirmed appointment).",
      isSuggestedOnly: true,
    };
  }

  if (lead.nextFollowUpAt) {
    const d = formatIsoTimestampDate(lead.nextFollowUpAt);
    return {
      compactLabel: `Follow-up ${d}`,
      headline: `Follow up on ${d}`,
      detail:
        locations.length > 0
          ? `Share matching options in ${locations.join(", ")} and confirm interest.`
          : "Call customer to confirm property requirements and next steps.",
      isSuggestedOnly: false,
    };
  }

  return {
    compactLabel: "Qualify & schedule",
    headline: "Call customer to confirm requirements and schedule next step",
    detail:
      locations.length > 0
        ? `Confirm budget, size, and visit availability for ${locations.join(", ")}.`
        : "Qualify preferred locations, budget, and visit availability.",
    isSuggestedOnly: true,
  };
}

export function resolveKnownAudioDuration(
  elementDuration: number,
  decodedDuration: number | null,
  fallbackDurationSeconds: number | null | undefined,
): number {
  if (Number.isFinite(elementDuration) && elementDuration > 0) {
    return elementDuration;
  }
  if (
    decodedDuration !== null &&
    Number.isFinite(decodedDuration) &&
    decodedDuration > 0
  ) {
    return decodedDuration;
  }
  if (
    typeof fallbackDurationSeconds === "number" &&
    Number.isFinite(fallbackDurationSeconds) &&
    fallbackDurationSeconds > 0
  ) {
    return fallbackDurationSeconds;
  }
  return 0;
}
