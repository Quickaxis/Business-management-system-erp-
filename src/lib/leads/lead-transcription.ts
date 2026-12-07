import crypto from "node:crypto";
import { GoogleGenAI } from "@google/genai";
import {
  LeadCapturePipelineError,
  parseRetryAfterMs,
} from "./lead-capture-errors.ts";

export type SttProviderName = "google_stt" | "openai_whisper" | "gemini_stt_fallback";

export interface TranscribeAudioInput {
  audioBytes: Uint8Array;
  mimeType: string;
  durationSeconds: number | null;
}

export interface TranscribeAudioResult {
  transcript: string;
  provider: SttProviderName;
  languageHints: string[];
}

export interface GoogleServiceAccountCredentials {
  clientEmail: string;
  privateKey: string;
  tokenUri: string;
}

export function resolveGoogleSttCredentials(
  env: Record<string, string | undefined> = process.env,
): {
  apiKey: string | null;
  serviceAccount: GoogleServiceAccountCredentials | null;
} {
  const apiKey = env.GOOGLE_CLOUD_STT_API_KEY?.trim() || null;

  const rawJson = env.GOOGLE_CLOUD_STT_SERVICE_ACCOUNT_JSON?.trim();
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as {
        client_email?: string;
        private_key?: string;
        token_uri?: string;
      };
      if (parsed.client_email && parsed.private_key) {
        return {
          apiKey,
          serviceAccount: {
            clientEmail: parsed.client_email,
            privateKey: parsed.private_key.replace(/\\n/g, "\n"),
            tokenUri: parsed.token_uri || "https://oauth2.googleapis.com/token",
          },
        };
      }
    } catch {
      // Fall through to individual env vars
    }
  }

  const clientEmail = env.GOOGLE_CLOUD_CLIENT_EMAIL?.trim();
  const privateKey = env.GOOGLE_CLOUD_PRIVATE_KEY?.trim();
  if (clientEmail && privateKey) {
    return {
      apiKey,
      serviceAccount: {
        clientEmail,
        privateKey: privateKey.replace(/\\n/g, "\n"),
        tokenUri: "https://oauth2.googleapis.com/token",
      },
    };
  }

  return { apiKey, serviceAccount: null };
}

export function isGoogleSttConfigured(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const creds = resolveGoogleSttCredentials(env);
  return Boolean(creds.apiKey || creds.serviceAccount);
}

export function mapMimeToGoogleSttEncoding(mimeType: string): string {
  const normalized = mimeType.toLowerCase().split(";")[0].trim();
  switch (normalized) {
    case "audio/webm":
      return "WEBM_OPUS";
    case "audio/ogg":
      return "OGG_OPUS";
    case "audio/mpeg":
      return "MP3";
    case "audio/wav":
      return "LINEAR16";
    case "audio/mp4":
    default:
      return "ENCODING_UNSPECIFIED";
  }
}

let cachedToken: { accessToken: string; expiresAtMs: number; clientEmail: string } | null = null;

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function getGoogleAccessToken(
  sa: GoogleServiceAccountCredentials,
  fetchFn: typeof fetch,
): Promise<string> {
  if (
    cachedToken &&
    cachedToken.clientEmail === sa.clientEmail &&
    cachedToken.expiresAtMs > Date.now() + 60_000
  ) {
    return cachedToken.accessToken;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64UrlEncode(
    JSON.stringify({
      iss: sa.clientEmail,
      scope: "https://www.googleapis.com/auth/cloud-platform",
      aud: sa.tokenUri,
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );

  const signingInput = `${header}.${claim}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(signingInput);
  const signature = base64UrlEncode(signer.sign(sa.privateKey));
  const assertion = `${signingInput}.${signature}`;

  const tokenRes = await fetchFn(sa.tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString(),
    signal: AbortSignal.timeout(10_000),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text().catch(() => "");
    throw new LeadCapturePipelineError(
      `Google Cloud OAuth token exchange failed (${tokenRes.status}). ${errText.slice(0, 120)}`,
      {
        category: tokenRes.status >= 500 ? "service_unavailable" : "auth_error",
        retryable: tokenRes.status >= 500,
        upstreamStatus: tokenRes.status,
      },
    );
  }

  const tokenJson = (await tokenRes.json()) as {
    access_token?: string;
    expires_in?: number;
  };
  if (!tokenJson.access_token) {
    throw new LeadCapturePipelineError(
      "Google Cloud OAuth response did not include an access token.",
      { category: "auth_error", retryable: false },
    );
  }

  cachedToken = {
    accessToken: tokenJson.access_token,
    expiresAtMs: Date.now() + Math.max(60, Number(tokenJson.expires_in ?? 3600)) * 1000,
    clientEmail: sa.clientEmail,
  };
  return tokenJson.access_token;
}

interface GoogleSttAlternative {
  transcript?: string;
}

interface GoogleSttResult {
  alternatives?: GoogleSttAlternative[];
}

interface GoogleSttResponse {
  results?: GoogleSttResult[];
  name?: string;
  done?: boolean;
  error?: { code?: number; message?: string; status?: string };
  response?: { results?: GoogleSttResult[] };
}

function extractTranscriptFromGoogleResults(results: GoogleSttResult[] | undefined): string {
  if (!Array.isArray(results)) return "";
  return results
    .map((r) => r.alternatives?.[0]?.transcript?.trim() ?? "")
    .filter((t) => t.length > 0)
    .join(" ")
    .trim();
}

function buildGoogleHttpError(
  status: number,
  headers: Headers,
  bodyText: string,
): Error {
  const err = new Error(bodyText || `Google Speech-to-Text error (${status})`) as Error & {
    status?: number;
    headers?: Headers;
    retryAfterMs?: number | null;
  };
  err.status = status;
  err.headers = headers;
  err.retryAfterMs = parseRetryAfterMs({ headers, message: bodyText });
  return err;
}

export async function transcribeWithGoogleCloudStt(
  input: TranscribeAudioInput,
  deps?: {
    env?: Record<string, string | undefined>;
    fetchFn?: typeof fetch;
    pollIntervalMs?: number;
    maxPollAttempts?: number;
  },
): Promise<TranscribeAudioResult> {
  const env = deps?.env ?? process.env;
  const fetchFn = deps?.fetchFn ?? fetch;
  const creds = resolveGoogleSttCredentials(env);

  if (!creds.apiKey && !creds.serviceAccount) {
    throw new LeadCapturePipelineError(
      "Google Cloud Speech-to-Text credentials are not configured on the server.",
      { category: "stt_config_error", retryable: false },
    );
  }

  const languageCode = env.GOOGLE_CLOUD_STT_LANGUAGE_CODE?.trim() || "en-IN";
  const alternativeLanguageCodes = (
    env.GOOGLE_CLOUD_STT_ALT_LANGUAGES?.trim() || "hi-IN,as-IN"
  )
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const encoding = mapMimeToGoogleSttEncoding(input.mimeType);
  const useLongRunning =
    (input.durationSeconds ?? 0) > 55 || input.audioBytes.byteLength > 4_500_000;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  let querySuffix = "";
  if (creds.serviceAccount) {
    const token = await getGoogleAccessToken(creds.serviceAccount, fetchFn);
    headers.Authorization = `Bearer ${token}`;
  } else if (creds.apiKey) {
    querySuffix = `?key=${encodeURIComponent(creds.apiKey)}`;
  }

  const endpoint = useLongRunning
    ? `https://speech.googleapis.com/v1/speech:longrunningrecognize${querySuffix}`
    : `https://speech.googleapis.com/v1/speech:recognize${querySuffix}`;

  const config: Record<string, unknown> = {
    languageCode,
    alternativeLanguageCodes,
    enableAutomaticPunctuation: true,
    model: env.GOOGLE_CLOUD_STT_MODEL?.trim() || "latest_long",
  };
  if (encoding !== "ENCODING_UNSPECIFIED") {
    config.encoding = encoding;
  }

  const res = await fetchFn(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      config,
      audio: {
        content: Buffer.from(input.audioBytes).toString("base64"),
      },
    }),
    signal: AbortSignal.timeout(40_000),
  });

  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    throw buildGoogleHttpError(res.status, res.headers, bodyText);
  }

  const payload = (await res.json()) as GoogleSttResponse;

  let results = payload.results;
  if (useLongRunning && payload.name && !payload.done) {
    const pollIntervalMs = deps?.pollIntervalMs ?? 2_000;
    const maxPolls = deps?.maxPollAttempts ?? 15;
    let completedPayload: GoogleSttResponse | null = null;

    for (let i = 0; i < maxPolls; i++) {
      if (pollIntervalMs > 0) {
        await new Promise((r) => setTimeout(r, pollIntervalMs));
      }
      const opRes = await fetchFn(
        `https://speech.googleapis.com/v1/operations/${encodeURIComponent(payload.name)}${querySuffix}`,
        {
          method: "GET",
          headers,
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!opRes.ok) {
        const bodyText = await opRes.text().catch(() => "");
        throw buildGoogleHttpError(opRes.status, opRes.headers, bodyText);
      }
      const opJson = (await opRes.json()) as GoogleSttResponse;
      if (opJson.done) {
        if (opJson.error) {
          throw new LeadCapturePipelineError(
            opJson.error.message || "Google Speech-to-Text long-running operation failed.",
            {
              category:
                opJson.error.code === 3 ? "invalid_audio" : "service_unavailable",
              retryable: opJson.error.code !== 3,
              upstreamStatus: opJson.error.code ?? null,
            },
          );
        }
        completedPayload = opJson;
        break;
      }
    }

    if (!completedPayload) {
      throw new LeadCapturePipelineError(
        "Speech-to-Text long-running transcription is still processing.",
        { category: "timeout", retryable: true, upstreamStatus: 504 },
      );
    }
    results = completedPayload.response?.results ?? completedPayload.results;
  }

  const transcript = extractTranscriptFromGoogleResults(results);
  if (!transcript) {
    throw new LeadCapturePipelineError(
      "No speech could be transcribed from this voice recording.",
      { category: "invalid_audio", retryable: false, upstreamStatus: 400 },
    );
  }

  return {
    transcript,
    provider: "google_stt",
    languageHints: [languageCode, ...alternativeLanguageCodes],
  };
}

export async function transcribeWithOpenAIWhisper(
  input: TranscribeAudioInput,
  deps?: {
    apiKey?: string;
    model?: string;
    fetchFn?: typeof fetch;
  },
): Promise<TranscribeAudioResult> {
  const apiKey = deps?.apiKey ?? process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    throw new LeadCapturePipelineError(
      "OpenAI transcription credentials are not configured on the server.",
      { category: "stt_config_error", retryable: false },
    );
  }
  if (!input.audioBytes.byteLength) {
    throw new LeadCapturePipelineError(
      "Voice recording is empty.",
      { category: "invalid_audio", retryable: false },
    );
  }

  const fetchFn = deps?.fetchFn ?? fetch;
  const model = deps?.model || process.env.OPENAI_STT_MODEL?.trim() || "whisper-1";
  const extensionByMime: Record<string, string> = {
    "audio/webm": "webm",
    "audio/mp4": "m4a",
    "audio/ogg": "ogg",
    "audio/mpeg": "mp3",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
  };
  const normalizedMime = input.mimeType.toLowerCase().split(";")[0].trim();
  const extension = extensionByMime[normalizedMime] ?? "webm";
  const form = new FormData();
  form.set("file", new Blob([Buffer.from(input.audioBytes)], { type: normalizedMime }), "voice-note." + extension);
  form.set("model", model);
  form.set("response_format", "json");
  form.set("prompt", "Transcribe verbatim. The recording may contain Hindi, Hinglish, English, Assamese, Indian names, phone numbers, rupee amounts, and place names. Preserve the original spoken language and exact names and numbers.");

  const response = await fetchFn("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: "Bearer " + apiKey },
    body: form,
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    const err = new Error("OpenAI transcription request failed (" + response.status + ").") as Error & {
      status?: number;
      headers?: Headers;
    };
    err.status = response.status;
    err.headers = response.headers;
    throw err;
  }

  const payload = (await response.json()) as { text?: string };
  const transcript = typeof payload.text === "string" ? payload.text.trim() : "";
  if (!transcript) {
    throw new LeadCapturePipelineError(
      "OpenAI transcription returned no speech for this recording.",
      { category: "invalid_audio", retryable: false, upstreamStatus: 422 },
    );
  }

  return {
    transcript,
    provider: "openai_whisper",
    languageHints: ["auto"],
  };
}

export async function transcribeWithGeminiFallback(
  input: TranscribeAudioInput,
  deps?: {
    apiKey?: string;
    model?: string;
    generateFn?: (params: {
      model: string;
      base64Audio: string;
      mimeType: string;
    }) => Promise<string>;
  },
): Promise<TranscribeAudioResult> {
  const apiKey = deps?.apiKey ?? process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new LeadCapturePipelineError(
      "Neither Google Cloud Speech-to-Text nor GEMINI_API_KEY fallback is configured on the server.",
      { category: "stt_config_error", retryable: false },
    );
  }

  const model =
    deps?.model ||
    process.env.GEMINI_LEAD_MODEL?.trim() ||
    process.env.GEMINI_MODEL?.trim() ||
    "gemini-2.5-flash";

  let rawTranscript = "";
  if (deps?.generateFn) {
    rawTranscript = await deps.generateFn({
      model,
      base64Audio: Buffer.from(input.audioBytes).toString("base64"),
      mimeType: input.mimeType,
    });
  } else {
    const ai = new GoogleGenAI({ apiKey });
    const response = await ai.models.generateContent({
      model,
      contents: [
        {
          role: "user",
          parts: [
            {
              inlineData: {
                mimeType: input.mimeType,
                data: Buffer.from(input.audioBytes).toString("base64"),
              },
            },
            {
              text: "Transcribe this audio recording verbatim in the original spoken language(s) (Hindi, Hinglish, English, or Assamese). Preserve all customer names, numbers, and place names exactly as spoken. Return ONLY the verbatim transcript text with no commentary or markdown.",
            },
          ],
        },
      ],
      config: {
        temperature: 0,
        abortSignal: AbortSignal.timeout(30_000),
      },
    });
    rawTranscript = response.text ?? "";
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
    provider: "gemini_stt_fallback",
    languageHints: ["hi", "en", "as", "hinglish"],
  };
}

export async function transcribeAudioStageA(
  input: TranscribeAudioInput,
  deps?: {
    env?: Record<string, string | undefined>;
    fetchFn?: typeof fetch;
    geminiGenerateFn?: (params: {
      model: string;
      base64Audio: string;
      mimeType: string;
    }) => Promise<string>;
  },
): Promise<TranscribeAudioResult> {
  const env = deps?.env ?? process.env;
  const configuredMode = (env.LEAD_STT_PROVIDER?.trim() || "auto").toLowerCase();
  const googleConfigured = isGoogleSttConfigured(env);
  const openAiConfigured = Boolean(env.OPENAI_API_KEY?.trim());
  const allowGemini = env.LEAD_STT_ALLOW_GEMINI_FALLBACK !== "false";
  const attempts: Array<() => Promise<TranscribeAudioResult>> = [];

  if (configuredMode === "google") {
    attempts.push(() => transcribeWithGoogleCloudStt(input, { env, fetchFn: deps?.fetchFn }));
  } else if (configuredMode === "openai") {
    attempts.push(() => transcribeWithOpenAIWhisper(input, {
      apiKey: env.OPENAI_API_KEY?.trim(),
      model: env.OPENAI_STT_MODEL?.trim(),
      fetchFn: deps?.fetchFn,
    }));
  } else if (configuredMode === "gemini") {
    attempts.push(() => transcribeWithGeminiFallback(input, {
      apiKey: env.GEMINI_API_KEY?.trim(),
      model: env.GEMINI_LEAD_MODEL?.trim() || env.GEMINI_MODEL?.trim(),
      generateFn: deps?.geminiGenerateFn,
    }));
  } else {
    if (googleConfigured) {
      attempts.push(() => transcribeWithGoogleCloudStt(input, { env, fetchFn: deps?.fetchFn }));
    }
    if (openAiConfigured) {
      attempts.push(() => transcribeWithOpenAIWhisper(input, {
        apiKey: env.OPENAI_API_KEY?.trim(),
        model: env.OPENAI_STT_MODEL?.trim(),
        fetchFn: deps?.fetchFn,
      }));
    }
    if (allowGemini) {
      attempts.push(() => transcribeWithGeminiFallback(input, {
        apiKey: env.GEMINI_API_KEY?.trim(),
        model: env.GEMINI_LEAD_MODEL?.trim() || env.GEMINI_MODEL?.trim(),
        generateFn: deps?.geminiGenerateFn,
      }));
    }
  }

  if (attempts.length === 0) {
    throw new LeadCapturePipelineError(
      "No speech-to-text provider is configured. Configure Google Cloud STT or OPENAI_API_KEY; Gemini fallback may be enabled explicitly.",
      { category: "stt_config_error", retryable: false },
    );
  }

  let lastError: unknown = null;
  for (const attempt of attempts) {
    try {
      return await attempt();
    } catch (error) {
      lastError = error;
    }
  }

  if (lastError instanceof LeadCapturePipelineError) throw lastError;
  const status =
    typeof lastError === "object" && lastError !== null &&
    typeof (lastError as { status?: unknown }).status === "number"
      ? (lastError as { status: number }).status
      : null;
  throw new LeadCapturePipelineError(
    "All configured speech-to-text providers failed to transcribe this recording. Check the provider status and retry.",
    {
      category: status === 401 || status === 403 ? "auth_error" : "service_unavailable",
      retryable: status === null || status === 429 || status >= 500,
      upstreamStatus: status,
    },
  );
}
