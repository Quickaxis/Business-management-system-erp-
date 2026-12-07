import { GoogleGenAI } from "@google/genai";
import {
  classifyProviderError,
  LeadCapturePipelineError,
} from "./lead-capture-errors.ts";
import {
  DEFAULT_LEAD_FALLBACK_MODEL,
  DEFAULT_LEAD_STT_MODEL,
} from "./lead-capture-schema.ts";

export type SttProviderName = "gemini_transcribe" | "gemini_fallback";

export interface TranscribeAudioInput {
  audioBytes: Uint8Array;
  mimeType: string;
  durationSeconds: number | null;
}

export interface TranscribeAudioResult {
  transcript: string;
  provider: SttProviderName;
  modelUsed: string;
  languageHints: string[];
}

export function isGeminiApiConfigured(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return Boolean(env.GEMINI_API_KEY?.trim());
}

export function buildTranscriptionPrompt(): string {
  return [
    "Transcribe this sales call / voice note audio verbatim.",
    "The speaker may use Hindi, Hinglish, English, Assamese, or code-switching between them.",
    "Preserve all customer names, phone numbers, local Assam/Dibrugarh place names, and rupee amounts accurately as spoken.",
    "Return ONLY the verbatim transcript text with no commentary, labels, or markdown formatting.",
    "If the audio contains only silence or no intelligible speech, return an empty string.",
  ].join(" ");
}

export async function transcribeAudioStageA(
  input: TranscribeAudioInput,
  deps?: {
    env?: Record<string, string | undefined>;
    apiKey?: string;
    model?: string;
    fallbackModel?: string | null;
    generateFn?: (params: {
      model: string;
      base64Audio: string;
      mimeType: string;
      prompt: string;
    }) => Promise<string>;
  },
): Promise<TranscribeAudioResult> {
  const env = deps?.env ?? process.env;
  const apiKey = deps?.apiKey ?? env.GEMINI_API_KEY?.trim();

  if (!deps?.generateFn && !apiKey) {
    throw new LeadCapturePipelineError(
      "GEMINI_API_KEY is not configured on the server.",
      { category: "config_error", retryable: false },
    );
  }

  const primaryModel =
    deps?.model?.trim() ||
    env.GEMINI_LEAD_STT_MODEL?.trim() ||
    DEFAULT_LEAD_STT_MODEL;

  const fallbackModel =
    deps?.fallbackModel !== undefined
      ? deps.fallbackModel?.trim() || null
      : env.GEMINI_LEAD_STT_FALLBACK_MODEL !== undefined
        ? env.GEMINI_LEAD_STT_FALLBACK_MODEL.trim() || null
        : DEFAULT_LEAD_FALLBACK_MODEL;

  const base64Audio = Buffer.from(input.audioBytes).toString("base64");
  const prompt = buildTranscriptionPrompt();

  const runModel = async (modelName: string): Promise<string> => {
    if (deps?.generateFn) {
      return deps.generateFn({
        model: modelName,
        base64Audio,
        mimeType: input.mimeType,
        prompt,
      });
    }
    const ai = new GoogleGenAI({ apiKey: apiKey! });
    const response = await ai.models.generateContent({
      model: modelName,
      contents: [
        {
          role: "user",
          parts: [
            {
              inlineData: {
                mimeType: input.mimeType,
                data: base64Audio,
              },
            },
            { text: prompt },
          ],
        },
      ],
      config: {
        temperature: 0,
        abortSignal: AbortSignal.timeout(45_000),
      },
    });
    return response.text ?? "";
  };

  let rawTranscript = "";
  let modelUsed = primaryModel;
  let provider: SttProviderName = "gemini_transcribe";
  let lastProviderError: unknown = null;
  const modelAttempts = [
    { model: primaryModel, provider: "gemini_transcribe" as const },
    ...(fallbackModel && fallbackModel !== primaryModel
      ? [{ model: fallbackModel, provider: "gemini_fallback" as const }]
      : []),
  ];

  for (const attempt of modelAttempts) {
    try {
      const candidate = (await runModel(attempt.model)).trim();
      if (candidate) {
        rawTranscript = candidate;
        modelUsed = attempt.model;
        provider = attempt.provider;
        break;
      }
      // Some transcription deployments can return HTTP 200 with no text.
      // Treat that as a model-level failure and try the configured fallback.
      console.warn("[lead-capture-stt] model returned an empty transcript", {
        model: attempt.model,
      });
    } catch (err) {
      lastProviderError = err;
      const classified = classifyProviderError(err, "stt");
      const isConfigurationFailure =
        classified.category === "auth_error" ||
        classified.category === "config_error" ||
        classified.category === "stt_config_error";
      if (isConfigurationFailure) throw err;
      console.warn("[lead-capture-stt] model request failed", {
        model: attempt.model,
        category: classified.category,
        status: classified.upstreamStatus,
      });
    }
  }

  if (!rawTranscript.trim()) {
    if (lastProviderError) {
      // At least one provider failed; do not mislabel an outage as silent audio.
      throw lastProviderError;
    }
    throw new LeadCapturePipelineError(
      "Neither configured Gemini model returned a transcript. The recording may be silent or the transcription service returned an empty result.",
      { category: "invalid_audio", retryable: false, upstreamStatus: 422 },
    );
  }

  const transcript = rawTranscript.trim();

  return {
    transcript,
    provider,
    modelUsed,
    languageHints: ["hi", "hinglish", "en", "as"],
  };
}
