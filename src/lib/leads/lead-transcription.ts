import { GoogleGenAI } from "@google/genai";
import {
  classifyProviderError,
  LeadCapturePipelineError,
} from "./lead-capture-errors.ts";
import {
  DEFAULT_LEAD_STT_FALLBACK_MODEL,
  DEFAULT_LEAD_STT_MODEL,
  MAX_LEAD_AUDIO_BYTES,
} from "./lead-capture-schema.ts";

export function computeSttTimeoutMs(
  audioBytesLength: number,
  durationSeconds: number | null,
  isFallback = false,
): number {
  if (isFallback) {
    return 18_000;
  }
  const isLongAudio =
    audioBytesLength > 1_500_000 ||
    (typeof durationSeconds === "number" && durationSeconds > 60);
  return isLongAudio ? 32_000 : 24_000;
}

export type SttProviderName = "gemini_stt" | "gemini_stt_fallback";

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
    "Transcribe this sales call or voice note audio verbatim.",
    "The speaker may use Hindi, Hinglish, English, Assamese, or code-switching between them.",
    "Preserve all customer names, phone numbers, Indian locations, rupee amounts, property measurements, and spoken dates or timelines accurately as spoken.",
    "Do not extract CRM fields or summarize.",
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

  if (input.audioBytes.byteLength === 0) {
    throw new LeadCapturePipelineError(
      "Audio recording is empty.",
      { category: "invalid_audio", retryable: false, upstreamStatus: 400 },
    );
  }

  if (input.audioBytes.byteLength > MAX_LEAD_AUDIO_BYTES) {
    throw new LeadCapturePipelineError(
      "Audio recording exceeds the maximum 15 MB limit.",
      { category: "invalid_audio", retryable: false, upstreamStatus: 400 },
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
        : DEFAULT_LEAD_STT_FALLBACK_MODEL;

  const base64Audio = Buffer.from(input.audioBytes).toString("base64");
  const prompt = buildTranscriptionPrompt();

  const runModel = async (
    modelName: string,
    isFallback = false,
  ): Promise<string> => {
    if (deps?.generateFn) {
      return deps.generateFn({
        model: modelName,
        base64Audio,
        mimeType: input.mimeType,
        prompt,
      });
    }
    const timeoutMs = computeSttTimeoutMs(
      input.audioBytes.byteLength,
      input.durationSeconds,
      isFallback,
    );
    const ai = new GoogleGenAI({ apiKey: apiKey!, apiVersion: "v1beta" });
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
        abortSignal: AbortSignal.timeout(timeoutMs),
      },
    });
    return response.text ?? "";
  };

  let rawTranscript = "";
  let modelUsed = primaryModel;
  let provider: SttProviderName = "gemini_stt";

  const tryFallback = async (reasonErr: unknown): Promise<void> => {
    const canTryFallback =
      Boolean(fallbackModel) && fallbackModel !== primaryModel;
    if (!canTryFallback || !fallbackModel) {
      if (reasonErr instanceof Error) throw reasonErr;
      throw new LeadCapturePipelineError(
        "No speech could be transcribed from this voice recording.",
        { category: "invalid_audio", retryable: false, upstreamStatus: 400 },
      );
    }
    modelUsed = fallbackModel;
    provider = "gemini_stt_fallback";
    rawTranscript = await runModel(fallbackModel, true);
  };

  try {
    rawTranscript = await runModel(primaryModel);
    if (!rawTranscript.trim()) {
      await tryFallback(null);
    }
  } catch (err) {
    const classified = classifyProviderError(err, "stt");
    if (
      classified.retryable ||
      classified.category === "model_unavailable"
    ) {
      await tryFallback(err);
    } else {
      throw err;
    }
  }

  const transcript = rawTranscript.trim();
  if (!transcript) {
    throw new LeadCapturePipelineError(
      "No speech could be transcribed from this voice recording.",
      { category: "invalid_audio", retryable: false, upstreamStatus: 400 },
    );
  }

  return {
    transcript,
    provider,
    modelUsed,
    languageHints: ["hi", "hinglish", "en", "as"],
  };
}
