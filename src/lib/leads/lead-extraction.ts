import { GoogleGenAI } from "@google/genai";
import {
  classifyProviderError,
  LeadCapturePipelineError,
} from "./lead-capture-errors.ts";
import {
  buildLeadCaptureSystemPrompt,
  DEFAULT_LEAD_FALLBACK_MODEL,
  DEFAULT_LEAD_GEMINI_MODEL,
  LEAD_CAPTURE_RESPONSE_JSON_SCHEMA,
  leadCaptureExtractionSchema,
  normalizeRealEstateExtraction,
  type LeadCaptureExtraction,
} from "./lead-capture-schema.ts";

export interface ExtractLeadFromTranscriptInput {
  transcript: string;
  referenceDateIso: string;
  apiKey?: string;
  model?: string;
  fallbackModel?: string | null;
}

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

export function parseIndianCurrencyAmount(val: unknown): number | null {
  if (typeof val === "number") {
    return Number.isFinite(val) && val >= 0 ? Math.round(val) : null;
  }
  if (typeof val !== "string") return null;

  const cleaned = val
    .toLowerCase()
    .replace(/₹|rs\.?|inr/gi, "")
    .replace(/,/g, "")
    .trim();
  if (!cleaned) return null;

  const croreMatch = cleaned.match(/^(\d+(?:\.\d+)?)\s*(?:cr|crore|crores)$/);
  if (croreMatch) {
    return Math.round(Number(croreMatch[1]) * 10_000_000);
  }

  const lakhMatch = cleaned.match(/^(\d+(?:\.\d+)?)\s*(?:lac|lacs|lakh|lakhs|l)$/);
  if (lakhMatch) {
    return Math.round(Number(lakhMatch[1]) * 100_000);
  }

  const thousandMatch = cleaned.match(/^(\d+(?:\.\d+)?)\s*(?:k|thousand)$/);
  if (thousandMatch) {
    return Math.round(Number(thousandMatch[1]) * 1_000);
  }

  if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
    const num = Number(cleaned);
    return Number.isFinite(num) && num >= 0 ? Math.round(num) : null;
  }

  return null;
}

function coerceStringArray(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter((item) => item.length > 0);
  }
  if (typeof val === "string" && val.trim()) {
    return [val.trim()];
  }
  return [];
}

function coerceConfidence(val: unknown): "high" | "medium" | "low" {
  if (typeof val === "string") {
    const lower = val.trim().toLowerCase();
    if (lower === "high" || lower === "medium" || lower === "low") {
      return lower;
    }
  }
  return "low";
}

function coerceLeadTemperature(val: unknown): "hot" | "warm" | "cold" {
  if (typeof val === "string") {
    const lower = val.trim().toLowerCase();
    if (lower === "hot" || lower === "warm" || lower === "cold") {
      return lower;
    }
  }
  return "warm";
}

/**
 * Normalizes raw Gemini JSON output before Zod validation so minor formatting quirks
 * (wrapped arrays, stringified INR amounts, case differences, missing confidence keys)
 * do not cause false schema rejections, without ever inventing customer data.
 */
export function normalizeRawLeadExtractionJson(
  raw: unknown,
  verbatimTranscript: string,
): unknown {
  const unwrapped = Array.isArray(raw) ? raw[0] : raw;
  if (!unwrapped || typeof unwrapped !== "object") {
    return unwrapped;
  }

  const obj = unwrapped as Record<string, unknown>;
  const rawScore = parseIndianCurrencyAmount(obj.lead_score);
  const clampedScore =
    rawScore !== null ? Math.max(0, Math.min(100, Math.round(rawScore))) : 50;

  const rawConf =
    obj.field_confidence && typeof obj.field_confidence === "object"
      ? (obj.field_confidence as Record<string, unknown>)
      : {};

  return {
    ...obj,
    budget_min_inr: parseIndianCurrencyAmount(obj.budget_min_inr),
    budget_max_inr: parseIndianCurrencyAmount(obj.budget_max_inr),
    preferred_locations: coerceStringArray(obj.preferred_locations),
    landmarks_mentioned: coerceStringArray(obj.landmarks_mentioned),
    legal_terms: coerceStringArray(obj.legal_terms),
    customer_objections: coerceStringArray(obj.customer_objections),
    customer_statements: coerceStringArray(obj.customer_statements),
    agent_assumptions: coerceStringArray(obj.agent_assumptions),
    structured_notes: coerceStringArray(obj.structured_notes),
    lead_temperature: coerceLeadTemperature(obj.lead_temperature),
    lead_score: clampedScore,
    lead_score_explanation:
      typeof obj.lead_score_explanation === "string" &&
      obj.lead_score_explanation.trim().length > 0
        ? obj.lead_score_explanation.trim()
        : "Scored from transcribed voice inquiry.",
    recommended_next_action:
      typeof obj.recommended_next_action === "string" &&
      obj.recommended_next_action.trim().length > 0
        ? obj.recommended_next_action.trim()
        : "Follow up with customer on phone.",
    transcript: verbatimTranscript,
    field_confidence: {
      customer_name: coerceConfidence(rawConf.customer_name),
      interest: coerceConfidence(rawConf.interest),
      budget: coerceConfidence(rawConf.budget),
      location: coerceConfidence(rawConf.location),
      size: coerceConfidence(rawConf.size),
      timeline: coerceConfidence(rawConf.timeline),
      overall: coerceConfidence(rawConf.overall),
    },
  };
}

export async function extractLeadFromTranscriptStageB(
  input: ExtractLeadFromTranscriptInput,
  deps?: {
    generateTextJsonFn?: (params: {
      model: string;
      systemInstruction: string;
      promptText: string;
    }) => Promise<string>;
    logValidationPaths?: (paths: string[]) => void;
  },
): Promise<{ extraction: LeadCaptureExtraction; modelUsed: string }> {
  const transcript = input.transcript.trim();
  if (!transcript) {
    throw new LeadCapturePipelineError(
      "Transcript is empty or missing; cannot extract lead details.",
      { category: "invalid_transcript", retryable: false },
    );
  }

  const apiKey = input.apiKey ?? process.env.GEMINI_API_KEY?.trim();
  if (!deps?.generateTextJsonFn && !apiKey) {
    throw new LeadCapturePipelineError(
      "GEMINI_API_KEY is not configured on the server.",
      { category: "config_error", retryable: false },
    );
  }

  const primaryModel =
    input.model?.trim() ||
    process.env.GEMINI_LEAD_MODEL?.trim() ||
    DEFAULT_LEAD_GEMINI_MODEL;

  const fallbackModel =
    input.fallbackModel !== undefined
      ? input.fallbackModel?.trim() || null
      : process.env.GEMINI_LEAD_FALLBACK_MODEL !== undefined
        ? process.env.GEMINI_LEAD_FALLBACK_MODEL.trim() || null
        : DEFAULT_LEAD_FALLBACK_MODEL;

  const systemInstruction = buildLeadCaptureSystemPrompt(input.referenceDateIso);
  const promptText = [
    "Extract the structured CRM lead JSON strictly from the following verbatim voice-note transcript.",
    "Preserve the exact verbatim transcript in the `transcript` field.",
    "",
    "Verbatim Transcript:",
    transcript,
  ].join("\n");

  const runModel = async (
    modelName: string,
    isFallback = false,
  ): Promise<string> => {
    if (deps?.generateTextJsonFn) {
      return deps.generateTextJsonFn({
        model: modelName,
        systemInstruction,
        promptText,
      });
    }
    const ai = new GoogleGenAI({ apiKey: apiKey!, apiVersion: "v1beta" });
    const response = await ai.models.generateContent({
      model: modelName,
      contents: [{ role: "user", parts: [{ text: promptText }] }],
      config: {
        systemInstruction,
        responseMimeType: "application/json",
        responseJsonSchema: LEAD_CAPTURE_RESPONSE_JSON_SCHEMA,
        temperature: 0.1,
        abortSignal: AbortSignal.timeout(isFallback ? 15_000 : 18_000),
      },
    });
    return response.text?.trim() ?? "";
  };

  let rawText = "";
  let modelUsed = primaryModel;
  try {
    rawText = await runModel(primaryModel);
    if (!stripJsonCodeFences(rawText)) {
      throw new LeadCapturePipelineError(
        "Empty Gemini text extraction response.",
        { category: "service_unavailable", retryable: true },
      );
    }
  } catch (err) {
    const classified = classifyProviderError(err, "extraction");
    const canTryFallback =
      Boolean(fallbackModel) &&
      fallbackModel !== primaryModel &&
      (classified.retryable || classified.category === "model_unavailable");
    if (!canTryFallback || !fallbackModel) {
      throw err;
    }
    modelUsed = fallbackModel;
    rawText = await runModel(fallbackModel, true);
  }

  const cleanedJsonText = stripJsonCodeFences(rawText);
  if (!cleanedJsonText) {
    throw new LeadCapturePipelineError(
      "Empty Gemini text extraction response.",
      { category: "service_unavailable", retryable: true },
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(cleanedJsonText);
  } catch {
    throw new LeadCapturePipelineError(
      "Gemini returned malformed JSON during lead extraction.",
      { category: "validation_error", retryable: true },
    );
  }

  const normalizedRaw = normalizeRawLeadExtractionJson(parsedJson, transcript);
  const validated = leadCaptureExtractionSchema.safeParse(normalizedRaw);
  if (!validated.success) {
    const issuePaths = validated.error.issues.map(
      (issue) => `${issue.path.join(".") || "(root)"}:${issue.code}`,
    );
    const logPaths =
      deps?.logValidationPaths ??
      ((paths) =>
        console.warn(
          "[lead-extraction] Schema validation failed on paths:",
          JSON.stringify(paths),
        ));
    logPaths(issuePaths);
    throw new LeadCapturePipelineError(
      "Extracted lead data did not match the expected CRM schema.",
      { category: "validation_error", retryable: true },
    );
  }

  const normalized = normalizeRealEstateExtraction({
    ...validated.data,
    transcript,
  });

  return { extraction: normalized, modelUsed };
}
