import { GoogleGenAI } from "@google/genai";
import {
  classifyProviderError,
  LeadCapturePipelineError,
} from "./lead-capture-errors.ts";
import {
  buildLeadCaptureSystemPrompt,
  DEFAULT_LEAD_GEMINI_MODEL,
  LEAD_CAPTURE_RESPONSE_JSON_SCHEMA,
  leadCaptureExtractionSchema,
  normalizeLeadCaptureModelOutput,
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

export async function extractLeadFromTranscriptStageB(
  input: ExtractLeadFromTranscriptInput,
  deps?: {
    generateTextJsonFn?: (params: {
      model: string;
      systemInstruction: string;
      promptText: string;
    }) => Promise<string>;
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
    process.env.GEMINI_MODEL?.trim() ||
    DEFAULT_LEAD_GEMINI_MODEL;

  const fallbackModel =
    input.fallbackModel !== undefined
      ? input.fallbackModel?.trim() || null
      : process.env.GEMINI_LEAD_FALLBACK_MODEL?.trim() ||
        (primaryModel === "gemini-2.5-flash" ? "gemini-2.5-flash-lite" : null);

  const systemInstruction = buildLeadCaptureSystemPrompt(input.referenceDateIso);
  const promptText = [
    "Extract the structured CRM lead JSON strictly from the following verbatim voice-note transcript.",
    "Preserve the exact verbatim transcript in the `transcript` field.",
    "",
    "Verbatim Transcript:",
    transcript,
  ].join("\n");

  const runModel = async (modelName: string): Promise<string> => {
    if (deps?.generateTextJsonFn) {
      return deps.generateTextJsonFn({
        model: modelName,
        systemInstruction,
        promptText,
      });
    }
    const ai = new GoogleGenAI({ apiKey: apiKey! });
    const response = await ai.models.generateContent({
      model: modelName,
      contents: [{ role: "user", parts: [{ text: promptText }] }],
      config: {
        systemInstruction,
        responseMimeType: "application/json",
        responseJsonSchema: LEAD_CAPTURE_RESPONSE_JSON_SCHEMA,
        temperature: 0.1,
        abortSignal: AbortSignal.timeout(25_000),
      },
    });
    return response.text?.trim() ?? "";
  };

  let rawText = "";
  let modelUsed = primaryModel;
  try {
    rawText = await runModel(primaryModel);
  } catch (err) {
    const classified = classifyProviderError(err, "extraction");
    const canTryFallback =
      classified.retryable &&
      Boolean(fallbackModel) &&
      fallbackModel !== primaryModel;
    if (!canTryFallback || !fallbackModel) {
      throw err;
    }
    modelUsed = fallbackModel;
    rawText = await runModel(fallbackModel);
  }

  if (!rawText.trim()) {
    throw new LeadCapturePipelineError(
      "Empty Gemini text extraction response.",
      { category: "service_unavailable", retryable: true },
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    throw new LeadCapturePipelineError(
      "Gemini returned malformed JSON during lead extraction.",
      { category: "validation_error", retryable: true },
    );
  }

  const normalizedJson = normalizeLeadCaptureModelOutput(parsedJson);
  const validated = leadCaptureExtractionSchema.safeParse(normalizedJson);
  if (!validated.success) {
    throw new LeadCapturePipelineError(
      "Extracted lead data did not match the expected CRM schema.",
      { category: "validation_error", retryable: true },
    );
  }

  // Always preserve the Stage A verbatim transcript
  const normalized = normalizeRealEstateExtraction({
    ...validated.data,
    transcript,
  });

  return { extraction: normalized, modelUsed };
}
