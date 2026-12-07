import { z } from "zod";
import { Type, type Schema } from "@google/genai";
import {
  buildVocabularyPromptSection,
  extractCanonicalLegalTerms,
  extractCanonicalLocations,
  isLocationSupportedByTranscript,
} from "./real-estate-vocabulary.ts";

export const DEFAULT_LEAD_GEMINI_MODEL = "gemini-2.5-flash";

export const ALLOWED_LEAD_AUDIO_MIME_TYPES = new Set([
  "audio/webm",
  "audio/mp4",
  "audio/ogg",
  "audio/mpeg",
  "audio/wav",
]);

export const MAX_LEAD_AUDIO_BYTES = 15 * 1024 * 1024; // 15 MB

const confidenceLevelSchema = z.enum(["high", "medium", "low"]);

function cleanNullableString(val: unknown): string | null {
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  if (
    !trimmed ||
    trimmed.toLowerCase() === "null" ||
    trimmed.toLowerCase() === "unknown" ||
    trimmed.toLowerCase() === "n/a"
  ) {
    return null;
  }
  return trimmed;
}

function cleanStringArray(val: unknown): string[] {
  const values = Array.isArray(val) ? val : typeof val === "string" ? [val] : [];
  return values
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter((item) => item.length > 0);
}

function cleanNullableInrAmount(val: unknown): number | null {
  if (typeof val === "number") {
    return Number.isFinite(val) && val >= 0 ? val : null;
  }
  if (typeof val !== "string") return null;

  const value = val.trim().toLowerCase();
  if (!value || ["null", "unknown", "n/a", "not mentioned"].includes(value)) {
    return null;
  }

  const compact = value
    .replace(/[₹,]/g, "")
    .replace(/^(?:inr|rs\\.?|rupees?)\\s*/i, "")
    .trim();
  const match = compact.match(/^(\\d+(?:\\.\\d+)?)\\s*(crores?|cr|lakhs?|lacs?|lac|l|thousands?|k)?$/i);
  if (!match) return null;

  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount < 0) return null;

  const unit = (match[2] ?? "").toLowerCase();
  const multiplier = /^(?:crores?|cr)$/.test(unit)
    ? 10_000_000
    : /^(?:lakhs?|lacs?|lac|l)$/.test(unit)
      ? 100_000
      : /^(?:thousands?|k)$/.test(unit)
        ? 1_000
        : 1;
  const result = amount * multiplier;
  return Number.isFinite(result) ? result : null;
}

function cleanLeadScore(val: unknown): number {
  const parsed =
    typeof val === "number"
      ? val
      : typeof val === "string" && val.trim()
        ? Number(val.trim())
        : 0;
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.min(100, Math.round(parsed)));
}

function cleanConfidenceLevel(val: unknown): "high" | "medium" | "low" {
  if (typeof val !== "string") return "low";
  const value = val.trim().toLowerCase();
  if (value.includes("high")) return "high";
  if (value.includes("medium") || value.includes("moderate")) return "medium";
  return "low";
}

function cleanFieldConfidence(val: unknown): {
  customer_name: "high" | "medium" | "low";
  interest: "high" | "medium" | "low";
  budget: "high" | "medium" | "low";
  location: "high" | "medium" | "low";
  size: "high" | "medium" | "low";
  timeline: "high" | "medium" | "low";
  overall: "high" | "medium" | "low";
} {
  const source =
    val && typeof val === "object" && !Array.isArray(val)
      ? (val as Record<string, unknown>)
      : {};
  return {
    customer_name: cleanConfidenceLevel(source.customer_name ?? source.customerName),
    interest: cleanConfidenceLevel(source.interest ?? source.property_interest),
    budget: cleanConfidenceLevel(source.budget),
    location: cleanConfidenceLevel(source.location),
    size: cleanConfidenceLevel(source.size),
    timeline: cleanConfidenceLevel(source.timeline),
    overall: cleanConfidenceLevel(source.overall),
  };
}

function cleanLeadTemperature(val: unknown): "hot" | "warm" | "cold" {
  if (typeof val !== "string") return "cold";
  const value = val.trim().toLowerCase();
  if (value.includes("hot")) return "hot";
  if (value.includes("warm")) return "warm";
  return "cold";
}

function cleanRequiredText(val: unknown, fallback: string): string {
  return typeof val === "string" && val.trim() ? val.trim() : fallback;
}

function cleanIsoDate(val: unknown): string | null {
  const s = cleanNullableString(val);
  if (!s) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

export const leadCaptureExtractionSchema = z.object({
  customer_name: z.preprocess(
    cleanNullableString,
    z.string().max(120).nullable(),
  ),
  customer_name_evidence: z.preprocess(
    cleanNullableString,
    z.string().max(240).nullable(),
  ).optional().default(null),
  property_or_product_interest: z.preprocess(
    cleanNullableString,
    z.string().max(160).nullable(),
  ),
  budget_min_inr: z.preprocess(
    cleanNullableInrAmount,
    z.number().finite().nonnegative().nullable(),
  ),
  budget_max_inr: z.preprocess(
    cleanNullableInrAmount,
    z.number().finite().nonnegative().nullable(),
  ),
  budget_text: z.preprocess(cleanNullableString, z.string().max(160).nullable()),
  preferred_location: z.preprocess(
    cleanNullableString,
    z.string().max(160).nullable(),
  ),
  preferred_locations: z
    .preprocess(cleanStringArray, z.array(z.string().max(120)))
    .optional()
    .default([]),
  landmarks_mentioned: z
    .preprocess(cleanStringArray, z.array(z.string().max(120)))
    .optional()
    .default([]),
  land_type: z
    .preprocess(cleanNullableString, z.string().max(80).nullable())
    .optional()
    .default(null),
  legal_terms: z
    .preprocess(cleanStringArray, z.array(z.string().max(80)))
    .optional()
    .default([]),
  plot_or_flat_size: z.preprocess(
    cleanNullableString,
    z.string().max(120).nullable(),
  ),
  purchase_timeline: z.preprocess(
    cleanNullableString,
    z.string().max(160).nullable(),
  ),
  customer_intent: z.preprocess(
    cleanNullableString,
    z.string().max(400).nullable(),
  ),
  customer_requirements: z.preprocess(
    cleanNullableString,
    z.string().max(1500).nullable(),
  ),
  customer_objections: z.preprocess(cleanStringArray, z.array(z.string().max(300))),
  customer_statements: z.preprocess(cleanStringArray, z.array(z.string().max(400))),
  agent_assumptions: z.preprocess(cleanStringArray, z.array(z.string().max(400))),
  lead_temperature: z.preprocess(
    cleanLeadTemperature,
    z.enum(["hot", "warm", "cold"]),
  ),
  lead_score: z.preprocess(
    cleanLeadScore,
    z.number().int().min(0).max(100),
  ),
  lead_score_explanation: z.preprocess(
    (val) => cleanRequiredText(val, "Score explanation unavailable; review the transcript."),
    z.string().trim().min(1).max(600),
  ),
  recommended_next_action: z.preprocess(
    (val) => cleanRequiredText(val, "Review the transcript and complete lead qualification."),
    z.string().trim().min(1).max(400),
  ),
  suggested_follow_up_date: z.preprocess(cleanIsoDate, z.string().nullable()),
  follow_up_time: z
    .preprocess(cleanNullableString, z.string().max(40).nullable())
    .optional()
    .default(null),
  office_visit_date: z
    .preprocess(cleanIsoDate, z.string().nullable())
    .optional()
    .default(null),
  office_visit_time: z
    .preprocess(cleanNullableString, z.string().max(40).nullable())
    .optional()
    .default(null),
  site_visit_date: z
    .preprocess(cleanIsoDate, z.string().nullable())
    .optional()
    .default(null),
  site_visit_time: z
    .preprocess(cleanNullableString, z.string().max(40).nullable())
    .optional()
    .default(null),
  meeting_date: z
    .preprocess(cleanIsoDate, z.string().nullable())
    .optional()
    .default(null),
  meeting_time: z
    .preprocess(cleanNullableString, z.string().max(40).nullable())
    .optional()
    .default(null),
  payment_or_booking_date: z
    .preprocess(cleanIsoDate, z.string().nullable())
    .optional()
    .default(null),
  structured_notes: z
    .preprocess(cleanStringArray, z.array(z.string().max(300)))
    .optional()
    .default([]),
  spoken_language_summary: z.preprocess(
    cleanNullableString,
    z.string().max(120).nullable(),
  ),
  transcript: z.preprocess(
    cleanNullableString,
    z.string().trim().min(1).max(8000),
  ),
  field_confidence: z.preprocess(cleanFieldConfidence, z.object({
    customer_name: confidenceLevelSchema,
    interest: confidenceLevelSchema,
    budget: confidenceLevelSchema,
    location: confidenceLevelSchema,
    size: confidenceLevelSchema,
    timeline: confidenceLevelSchema,
    overall: confidenceLevelSchema,
  })),
});

/**
 * Gemini can occasionally return equivalent fields as strings, omit arrays, or
 * wrap the extraction in a result object. Normalize only representation issues;
 * a real transcript is still required before a lead can be created.
 */
export function normalizeLeadCaptureModelOutput(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;

  const root = value as Record<string, unknown>;
  const nested = [root.lead, root.extracted_lead, root.lead_details, root.result].find(
    (candidate) =>
      candidate &&
      typeof candidate === "object" &&
      !Array.isArray(candidate),
  );
  const source = (nested ?? root) as Record<string, unknown>;

  return {
    ...source,
    transcript:
      source.transcript ??
      source.verbatim_transcript ??
      source.transcription ??
      source.transcript_text,
  };
}

export type LeadCaptureExtraction = z.infer<typeof leadCaptureExtractionSchema>;

export const LEAD_CAPTURE_RESPONSE_JSON_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    customer_name: { type: Type.STRING, nullable: true },
    customer_name_evidence: { type: Type.STRING, nullable: true },
    property_or_product_interest: { type: Type.STRING, nullable: true },
    budget_min_inr: { type: Type.NUMBER, nullable: true },
    budget_max_inr: { type: Type.NUMBER, nullable: true },
    budget_text: { type: Type.STRING, nullable: true },
    preferred_location: { type: Type.STRING, nullable: true },
    preferred_locations: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    landmarks_mentioned: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    land_type: { type: Type.STRING, nullable: true },
    legal_terms: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    plot_or_flat_size: { type: Type.STRING, nullable: true },
    purchase_timeline: { type: Type.STRING, nullable: true },
    customer_intent: { type: Type.STRING, nullable: true },
    customer_requirements: { type: Type.STRING, nullable: true },
    customer_objections: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    customer_statements: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    agent_assumptions: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    lead_temperature: {
      type: Type.STRING,
      enum: ["hot", "warm", "cold"],
    },
    lead_score: { type: Type.INTEGER },
    lead_score_explanation: { type: Type.STRING },
    recommended_next_action: { type: Type.STRING },
    suggested_follow_up_date: { type: Type.STRING, nullable: true },
    follow_up_time: { type: Type.STRING, nullable: true },
    office_visit_date: { type: Type.STRING, nullable: true },
    office_visit_time: { type: Type.STRING, nullable: true },
    site_visit_date: { type: Type.STRING, nullable: true },
    site_visit_time: { type: Type.STRING, nullable: true },
    meeting_date: { type: Type.STRING, nullable: true },
    meeting_time: { type: Type.STRING, nullable: true },
    payment_or_booking_date: { type: Type.STRING, nullable: true },
    structured_notes: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    spoken_language_summary: { type: Type.STRING, nullable: true },
    transcript: { type: Type.STRING },
    field_confidence: {
      type: Type.OBJECT,
      properties: {
        customer_name: { type: Type.STRING, enum: ["high", "medium", "low"] },
        interest: { type: Type.STRING, enum: ["high", "medium", "low"] },
        budget: { type: Type.STRING, enum: ["high", "medium", "low"] },
        location: { type: Type.STRING, enum: ["high", "medium", "low"] },
        size: { type: Type.STRING, enum: ["high", "medium", "low"] },
        timeline: { type: Type.STRING, enum: ["high", "medium", "low"] },
        overall: { type: Type.STRING, enum: ["high", "medium", "low"] },
      },
      required: [
        "customer_name",
        "interest",
        "budget",
        "location",
        "size",
        "timeline",
        "overall",
      ],
    },
  },
  required: [
    "customer_name",
    "property_or_product_interest",
    "budget_min_inr",
    "budget_max_inr",
    "budget_text",
    "preferred_location",
    "plot_or_flat_size",
    "purchase_timeline",
    "customer_intent",
    "customer_requirements",
    "customer_objections",
    "customer_statements",
    "agent_assumptions",
    "lead_temperature",
    "lead_score",
    "lead_score_explanation",
    "recommended_next_action",
    "suggested_follow_up_date",
    "spoken_language_summary",
    "transcript",
    "field_confidence",
  ],
};

export function buildLeadCaptureSystemPrompt(referenceDateIso: string): string {
  return [
    "You are an expert real-estate and business CRM voice-note analyst for an Indian ERP.",
    `Today's reference date (IST) is ${referenceDateIso}.`,
    "The audio note is recorded by a sales agent (Ashok Neog) summarizing a customer call or inquiry.",
    "Languages may include Hindi, English, Assamese, Hinglish, or natural code-switching between them.",
    "",
    "STRICT EXTRACTION RULES:",
    "1. Preserve the verbatim original spoken transcript in `transcript`. Preserve spoken proper nouns, customer names, and place names (e.g., Dibrugarh, Guwahati, Jorhat, 2 katha) accurately without translating or altering them.",
    "2. CUSTOMER NAME: Extract `customer_name` EXCLUSIVELY from the audio, even when spoken casually in Hindi, English, Assamese, or Hinglish sentences (e.g., 'Customer name Kamal bhai', 'Customer ka naam Rahul Sharma hai', 'Naam Priya', 'Kamal-e phone korise', 'Client Arjun Das').",
    "   - Cleanly capitalize the spoken name and drop casual trailing honorifics like 'bhai', 'ji', 'da', 'sir', 'madam' when they follow a name (e.g., 'kamal bhai' -> 'Kamal').",
    "   - Record the exact spoken phrase supporting the name in `customer_name_evidence` (e.g., 'Customer name kamal bhai').",
    "   - Do NOT return null just because the speaker paused or used a questioning inflection if a clear customer name was stated. Return null ONLY when no customer name is spoken or multiple different names make it genuinely ambiguous. NEVER invent a name.",
    "3. NEVER INVENT MISSING VALUES: If budget, plot/flat size, location, timeline, or follow-up date is not mentioned, return null.",
    "4. DISTINGUISH FACTS VS ASSUMPTIONS: Put concrete facts attributed to the customer into `customer_statements` and Ashok's own guesses/opinions into `agent_assumptions`.",
    "5. BUDGET: Convert Indian units accurately when explicitly stated (e.g. 25 lakh -> 2500000, 1.2 cr -> 12000000). If a range is mentioned, set `budget_min_inr` and `budget_max_inr`; if a single figure is mentioned, set both or `budget_max_inr` accurately. Leave null if unmentioned.",
    "6. MULTIPLE LOCATIONS: Extract ALL mentioned preferred localities into `preferred_locations` (array) and summarize them in `preferred_location`. Do not put pure landmarks into `preferred_locations` unless also stated as a locality. NEVER fuzzy-guess or add an unmentioned vocabulary location when a spoken locality is not an exact alias (e.g., 'Borgaw' is NOT 'Bongal Gaon' — keep 'Borgaw' as spoken and do NOT add 'Bongal Gaon').",
    "7. SEPARATE VISIT & FOLLOW-UP DATES: Strictly separate `office_visit_date`, `site_visit_date`, `meeting_date`, `suggested_follow_up_date`, and `payment_or_booking_date` (all YYYY-MM-DD, resolved from today's IST reference date for relative phrases like 'tomorrow', 'next Monday', 'next month'). Only populate `*_time` if the speaker explicitly specifies a time. NEVER copy `office_visit_date` or `site_visit_date` into `suggested_follow_up_date` unless a separate follow-up call date was explicitly stated.",
    "8. PROPERTY TYPE VS LAND TYPE: Keep `property_or_product_interest` (e.g., Land, Residential Plot, Commercial Plot, Flat, Apartment) strictly separate from `land_type` (ONLY legal/patta status like Miyadi Patta, Annual Patta, Periodic Patta, or null if unmentioned). NEVER put 'Residential Plot' into `land_type`.",
    "9. STRUCTURED NOTES: Provide concise, readable bullet points in `structured_notes` without repeating the customer's name or generic filler.",
    "9. SCORE & TEMPERATURE: Classify `lead_temperature` as 'hot', 'warm', or 'cold', assign `lead_score` (0-100), explain the score concisely in `lead_score_explanation`, and provide a clear `recommended_next_action`.",
    "10. CONFIDENCE: Rate each field's extraction confidence honestly as 'high', 'medium', or 'low'.",
    "",
    buildVocabularyPromptSection(),
  ].join("\n");
}

/**
 * Normalizes extracted locations, landmarks, and land/legal terminology against
 * the approved Upper Assam vocabulary while keeping the original `transcript` untouched.
 */
export function normalizeRealEstateExtraction(
  ext: LeadCaptureExtraction,
): LeadCaptureExtraction {
  const locRes = extractCanonicalLocations({
    rawLocations: ext.preferred_locations,
    rawLocationString: ext.preferred_location,
    transcript: ext.transcript,
  });

  const legalRes = extractCanonicalLegalTerms({
    rawLandType: ext.land_type,
    rawTerms: ext.legal_terms,
    transcript: ext.transcript,
  });

  const mergedLocations = locRes.locations.filter((loc) =>
    isLocationSupportedByTranscript(loc, ext.transcript),
  );
  const preferredLocationSummary =
    mergedLocations.length > 0
      ? mergedLocations.join(", ").slice(0, 160)
      : ext.preferred_location;

  // Never silently copy office_visit_date or site_visit_date into suggested_follow_up_date
  // unless the transcript explicitly mentions a separate follow-up/call instruction.
  const hasExplicitFollowUpPhrase =
    /\b(call me|call back|follow[\s-]?up|ring|phone koribo|baad mein call)\b/i.test(
      ext.transcript,
    );
  let nextFollowUpDate = ext.suggested_follow_up_date;
  if (
    nextFollowUpDate &&
    (nextFollowUpDate === ext.office_visit_date ||
      nextFollowUpDate === ext.site_visit_date) &&
    !hasExplicitFollowUpPhrase
  ) {
    nextFollowUpDate = null;
  }

  return {
    ...ext,
    preferred_locations: mergedLocations,
    preferred_location: preferredLocationSummary,
    landmarks_mentioned: locRes.landmarks,
    land_type: legalRes.landType,
    legal_terms: legalRes.legalTerms,
    suggested_follow_up_date: nextFollowUpDate,
    field_confidence: locRes.hadAmbiguity
      ? { ...ext.field_confidence, location: "low" }
      : ext.field_confidence,
  };
}

export function buildLeadPlaceholderName(phoneNumber: string): string {
  const cleaned = phoneNumber.trim();
  return cleaned || "Unnamed Lead";
}

export function isPlaceholderLeadName(name: string | null | undefined): boolean {
  if (!name) return true;
  const trimmed = name.trim();
  if (!trimmed) return true;
  return (
    /^voice lead\b/i.test(trimmed) ||
    /^ai lead\b/i.test(trimmed) ||
    /^audio lead\b/i.test(trimmed) ||
    /^unnamed lead$/i.test(trimmed) ||
    /^unknown customer$/i.test(trimmed) ||
    /^unknown$/i.test(trimmed) ||
    /^[+0-9 ()-]{5,30}$/.test(trimmed)
  );
}

export interface ExistingLeadSnapshot {
  id: string;
  lead_name: string;
  interest: string | null;
  requirements: string | null;
  location: string | null;
  budget: number | null;
  priority: "hot" | "warm" | "cold";
  next_follow_up_at: string | null;
  notes: string | null;
  ai_score: number | null;
}

/**
 * Builds a non-destructive update patch for an existing lead matched by phone number.
 * Never overwrites confirmed existing customer information with uncertain (low-confidence) AI extraction.
 */
export function computeSafeLeadMergePatch(
  existing: ExistingLeadSnapshot,
  ext: LeadCaptureExtraction,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    ai_score: ext.lead_score,
    ai_insights: ext,
  };

  if (
    ext.customer_name &&
    ext.field_confidence.customer_name !== "low" &&
    isPlaceholderLeadName(existing.lead_name)
  ) {
    patch.lead_name = ext.customer_name.slice(0, 120);
  }

  if (
    !existing.interest &&
    ext.property_or_product_interest &&
    ext.field_confidence.interest !== "low"
  ) {
    patch.interest = ext.property_or_product_interest.slice(0, 160);
  }

  if (
    !existing.location &&
    ext.preferred_location &&
    ext.field_confidence.location !== "low"
  ) {
    patch.location = ext.preferred_location.slice(0, 160);
  }

  const extractedBudget = ext.budget_max_inr ?? ext.budget_min_inr ?? null;
  if (
    existing.budget === null &&
    extractedBudget !== null &&
    ext.field_confidence.budget !== "low"
  ) {
    patch.budget = extractedBudget;
  }

  const nextReqParts = [
    ext.customer_requirements,
    ext.plot_or_flat_size ? `Size: ${ext.plot_or_flat_size}` : null,
    ext.purchase_timeline ? `Timeline: ${ext.purchase_timeline}` : null,
    ext.budget_text ? `Budget note: ${ext.budget_text}` : null,
  ].filter((v): v is string => Boolean(v && v.trim()));

  if (nextReqParts.length > 0 && !existing.requirements) {
    patch.requirements = nextReqParts.join(" · ");
  }

  if (
    !existing.next_follow_up_at &&
    ext.suggested_follow_up_date &&
    ext.field_confidence.timeline !== "low"
  ) {
    patch.next_follow_up_at = `${ext.suggested_follow_up_date}T10:00:00+05:30`;
  }

  // Only upgrade priority if overall confidence is not low (never downgrade a hot lead on uncertain AI output)
  if (ext.field_confidence.overall !== "low") {
    const rank = { cold: 1, warm: 2, hot: 3 } as const;
    if (rank[ext.lead_temperature] > rank[existing.priority]) {
      patch.priority = ext.lead_temperature;
    }
  }

  return patch;
}

export function buildLeadActivitySummary(
  ext: LeadCaptureExtraction,
  matchedExisting: boolean,
): string {
  const header = matchedExisting
    ? "AI Voice Note Update"
    : "AI Quick Lead Capture";
  const parts: string[] = [
    `${header} (${ext.lead_temperature.toUpperCase()}, Score ${ext.lead_score}/100): ${ext.lead_score_explanation}`,
  ];
  if (ext.customer_intent) parts.push(`Intent: ${ext.customer_intent}`);
  if (ext.recommended_next_action) {
    parts.push(`Next Action: ${ext.recommended_next_action}`);
  }
  if (ext.customer_objections.length > 0) {
    parts.push(`Objections: ${ext.customer_objections.join("; ")}`);
  }
  return parts.join(" | ");
}

