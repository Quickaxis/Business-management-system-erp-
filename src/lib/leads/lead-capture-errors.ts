import { sanitizeLogMessage } from "../money/scan-error-classifier.ts";

export type LeadCaptureErrorCategory =
  | "auth_error"
  | "model_unavailable"
  | "stt_config_error"
  | "config_error"
  | "quota_exceeded"
  | "service_unavailable"
  | "timeout"
  | "network_error"
  | "invalid_audio"
  | "invalid_transcript"
  | "invalid_request"
  | "validation_error"
  | "storage_error"
  | "db_error"
  | "unknown_error";

export interface ClassifiedLeadProviderError {
  category: LeadCaptureErrorCategory;
  retryable: boolean;
  upstreamStatus: number | null;
  retryAfterMs: number | null;
  detail: string;
  safeLogMessage: string;
}

export class LeadCapturePipelineError extends Error {
  readonly category: LeadCaptureErrorCategory;
  readonly retryable: boolean;
  readonly upstreamStatus: number | null;
  readonly retryAfterMs: number | null;

  constructor(
    message: string,
    opts: {
      category: LeadCaptureErrorCategory;
      retryable: boolean;
      upstreamStatus?: number | null;
      retryAfterMs?: number | null;
    },
  ) {
    super(message);
    this.name = "LeadCapturePipelineError";
    this.category = opts.category;
    this.retryable = opts.retryable;
    this.upstreamStatus = opts.upstreamStatus ?? null;
    this.retryAfterMs = opts.retryAfterMs ?? null;
  }
}

export function parseRetryAfterMs(
  errOrHeaders: unknown,
  nowMs = Date.now(),
): number | null {
  if (!errOrHeaders || typeof errOrHeaders !== "object") {
    return null;
  }

  const obj = errOrHeaders as Record<string, unknown>;
  if (typeof obj.retryAfterMs === "number" && Number.isFinite(obj.retryAfterMs) && obj.retryAfterMs >= 0) {
    return Math.round(obj.retryAfterMs);
  }
  if (
    typeof obj.retryAfterSeconds === "number" &&
    Number.isFinite(obj.retryAfterSeconds) &&
    obj.retryAfterSeconds >= 0
  ) {
    return Math.round(obj.retryAfterSeconds * 1000);
  }

  let rawHeader: string | null = null;
  const headers = obj.headers;
  if (headers && typeof headers === "object") {
    if (typeof (headers as Headers).get === "function") {
      rawHeader = (headers as Headers).get("retry-after");
    } else {
      const rec = headers as Record<string, unknown>;
      for (const [k, v] of Object.entries(rec)) {
        if (k.toLowerCase() === "retry-after" && typeof v === "string") {
          rawHeader = v;
          break;
        }
      }
    }
  }

  if (!rawHeader && typeof obj.message === "string") {
    const match = obj.message.match(/retry[- ]after[:\s]+(\d+)\s*s?/i);
    if (match) rawHeader = match[1];
  }

  if (!rawHeader) return null;
  const trimmed = rawHeader.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return Math.max(0, Math.round(Number(trimmed) * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - nowMs);
  }
  return null;
}

export function computeRetryDelayMs(params: {
  retryCount: number;
  retryAfterMs?: number | null;
  baseDelayMs?: number;
  maxDelayMs?: number;
  randomFn?: () => number;
}): number {
  const baseDelayMs = params.baseDelayMs ?? 15_000;
  const maxDelayMs = params.maxDelayMs ?? 600_000;
  const randomFn = params.randomFn ?? Math.random;

  const expDelay = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, params.retryCount));
  // +/- 20% jitter to avoid thundering-herd retries
  const jitterFactor = 0.8 + Math.max(0, Math.min(1, randomFn())) * 0.4;
  const jitteredMs = Math.round(expDelay * jitterFactor);

  const retryAfterMs =
    typeof params.retryAfterMs === "number" && Number.isFinite(params.retryAfterMs)
      ? Math.max(0, Math.round(params.retryAfterMs))
      : 0;

  return Math.max(1_000, Math.min(maxDelayMs, Math.max(jitteredMs, retryAfterMs)));
}

function extractStatusAndMessage(err: unknown): {
  name: string;
  status: number | null;
  code: string | null;
  message: string;
} {
  const name = err instanceof Error ? err.name : "";
  const obj =
    typeof err === "object" && err !== null
      ? (err as Record<string, unknown>)
      : null;

  let status = obj && typeof obj.status === "number" ? obj.status : null;
  let code = obj && typeof obj.code === "string" ? obj.code : null;
  let message =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : obj && typeof obj.message === "string"
          ? obj.message
          : "";

  const jsonStart = message.indexOf("{");
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(message.slice(jsonStart)) as {
        error?: { code?: number; message?: string; status?: string };
      };
      if (parsed.error) {
        if (typeof parsed.error.code === "number" && status === null) {
          status = parsed.error.code;
        }
        if (typeof parsed.error.status === "string" && code === null) {
          code = parsed.error.status;
        }
        if (typeof parsed.error.message === "string") {
          message = parsed.error.message;
        }
      }
    } catch {
      // Ignore non-JSON tails
    }
  }

  return { name, status, code, message };
}

export function classifyProviderError(
  err: unknown,
  stage: "stt" | "extraction",
): ClassifiedLeadProviderError {
  if (err instanceof LeadCapturePipelineError) {
    return {
      category: err.category,
      retryable: err.retryable,
      upstreamStatus: err.upstreamStatus,
      retryAfterMs: err.retryAfterMs,
      detail: err.message,
      safeLogMessage: sanitizeLogMessage(err.message),
    };
  }

  const { name, status, code, message } = extractStatusAndMessage(err);
  const retryAfterMs = parseRetryAfterMs(err);
  const combined = `${name} ${code ?? ""} ${message}`.toLowerCase();
  const safeLogMessage = sanitizeLogMessage(message || name || "Unknown error");
  const providerLabel =
    stage === "stt" ? "Speech-to-Text service" : "Gemini AI";

  if (
    name === "TimeoutError" ||
    name === "AbortError" ||
    /\b(timeout|timed out|aborted|etimedout|deadline_exceeded)\b/i.test(combined)
  ) {
    return {
      category: "timeout",
      retryable: true,
      upstreamStatus: status ?? 504,
      retryAfterMs,
      detail: `${providerLabel} timed out while processing.`,
      safeLogMessage,
    };
  }

  if (
    status === 429 ||
    /resource_exhausted|quota|rate limit|too many requests/i.test(combined)
  ) {
    return {
      category: "quota_exceeded",
      retryable: true,
      upstreamStatus: status ?? 429,
      retryAfterMs,
      detail: `${providerLabel} rate limit reached.`,
      safeLogMessage,
    };
  }

  if (
    status === 500 ||
    status === 502 ||
    status === 503 ||
    /unavailable|high demand|overloaded|internal error|service unavailable|bad gateway/i.test(
      combined,
    )
  ) {
    return {
      category: "service_unavailable",
      retryable: true,
      upstreamStatus: status ?? 503,
      retryAfterMs,
      detail: `${providerLabel} is temporarily unavailable.`,
      safeLogMessage,
    };
  }

  if (
    /econnreset|enotfound|econnrefused|network|fetch failed|socket hang up/i.test(
      combined,
    )
  ) {
    return {
      category: "network_error",
      retryable: true,
      upstreamStatus: status,
      retryAfterMs,
      detail: `Temporary network error contacting ${providerLabel}.`,
      safeLogMessage,
    };
  }

  if (
    status === 404 ||
    /not_found|is not found|no longer available|not supported for generatecontent/i.test(
      combined,
    )
  ) {
    return {
      category: "model_unavailable",
      retryable: false,
      upstreamStatus: status ?? 404,
      retryAfterMs: null,
      detail: `Configured ${providerLabel} model is unavailable.`,
      safeLogMessage,
    };
  }

  if (
    status === 401 ||
    status === 403 ||
    /api_key_invalid|invalid api key|permission_denied|unauthenticated|unauthorized/i.test(
      combined,
    )
  ) {
    return {
      category: "auth_error",
      retryable: false,
      upstreamStatus: status ?? 401,
      retryAfterMs: null,
      detail: `${providerLabel} authentication failed on the server.`,
      safeLogMessage,
    };
  }

  if (
    stage === "stt" &&
    (status === 400 ||
      /invalid_argument|bad encoding|unsupported|corrupt|invalid audio|empty audio/i.test(
        combined,
      ))
  ) {
    return {
      category: "invalid_audio",
      retryable: false,
      upstreamStatus: status ?? 400,
      retryAfterMs: null,
      detail: "Voice recording could not be decoded or contained invalid audio.",
      safeLogMessage,
    };
  }

  if (status === 400 || /invalid_argument|malformed|bad request/i.test(combined)) {
    return {
      category: "invalid_request",
      retryable: false,
      upstreamStatus: status ?? 400,
      retryAfterMs: null,
      detail: `${providerLabel} rejected the request payload.`,
      safeLogMessage,
    };
  }

  return {
    category: "unknown_error",
    retryable: true,
    upstreamStatus: status,
    retryAfterMs,
    detail: `Temporary ${stage === "stt" ? "transcription" : "AI extraction"} error.`,
    safeLogMessage,
  };
}

export function buildLeadJobStatusMessage(params: {
  canRetry: boolean;
  nextRetryCount: number;
  maxAttempts: number;
  detail: string;
}): string {
  const cleanDetail = params.detail.trim().replace(/\s*Retry scheduled automatically\.?/gi, "");
  if (params.canRetry) {
    return `${cleanDetail} Automatic retry ${params.nextRetryCount}/${params.maxAttempts} scheduled.`;
  }
  return `${cleanDetail} Action required: click Retry to try again.`;
}
