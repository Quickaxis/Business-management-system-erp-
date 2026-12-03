export type ScanErrorCategory =
  | "auth_error"
  | "quota_exceeded"
  | "model_unavailable"
  | "service_unavailable"
  | "invalid_request"
  | "timeout"
  | "network_error"
  | "unknown_error";

export interface ClassifiedScanError {
  category: ScanErrorCategory;
  httpStatus: number;
  upstreamStatus: number | null;
  upstreamCode: string | null;
  retryable: boolean;
  userMessage: string;
  safeLogMessage: string;
}

const DEFAULT_BASE_DELAY_MS = 600;
const DEFAULT_MAX_DELAY_MS = 3000;
const DEFAULT_MAX_RETRIES = 2;

export function sanitizeLogMessage(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED_KEY]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/g, "[REDACTED_IMAGE_DATA]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, "[REDACTED_ID]")
    .replace(/\b\d{8,}\b/g, "[REDACTED_NUM]")
    .slice(0, 300);
}

interface ParsedUpstreamError {
  status: number | null;
  code: string | null;
  message: string;
}

function parseUpstreamError(err: unknown): ParsedUpstreamError {
  const errObj =
    typeof err === "object" && err !== null
      ? (err as Record<string, unknown>)
      : null;

  const rawStatus =
    errObj && typeof errObj.status === "number" ? errObj.status : null;
  const rawCode =
    errObj && typeof errObj.code === "string" ? errObj.code : null;
  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : errObj && typeof errObj.message === "string"
          ? errObj.message
          : "";

  let parsedStatus = rawStatus;
  let parsedCode = rawCode;
  let parsedMessage = rawMessage;

  const jsonStart = rawMessage.indexOf("{");
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(rawMessage.slice(jsonStart)) as {
        error?: { code?: number; message?: string; status?: string };
      };
      if (parsed.error) {
        if (typeof parsed.error.code === "number" && parsedStatus === null) {
          parsedStatus = parsed.error.code;
        }
        if (typeof parsed.error.status === "string" && parsedCode === null) {
          parsedCode = parsed.error.status;
        }
        if (typeof parsed.error.message === "string") {
          parsedMessage = parsed.error.message;
        }
      }
    } catch {
      // Ignore non-JSON tails in error messages.
    }
  }

  return {
    status: parsedStatus,
    code: parsedCode,
    message: parsedMessage,
  };
}

export function classifyGeminiError(err: unknown): ClassifiedScanError {
  const errName = err instanceof Error ? err.name : "";
  const { status, code, message } = parseUpstreamError(err);
  const safeLogMessage = sanitizeLogMessage(message || errName || "Unknown error");
  const combined = `${errName} ${code ?? ""} ${message}`.toLowerCase();

  if (
    errName === "TimeoutError" ||
    errName === "AbortError" ||
    /\b(timeout|timed out|aborted)\b/i.test(combined)
  ) {
    return {
      category: "timeout",
      httpStatus: 504,
      upstreamStatus: status,
      upstreamCode: code,
      retryable: false,
      userMessage:
        "AI extraction timed out. Please retry or enter the transaction manually.",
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
      httpStatus: 502,
      upstreamStatus: status,
      upstreamCode: code,
      retryable: false,
      userMessage:
        "Gemini API authentication failed. Please verify the server GEMINI_API_KEY configuration.",
      safeLogMessage,
    };
  }

  if (
    status === 429 ||
    /resource_exhausted|quota|rate limit|too many requests/i.test(combined)
  ) {
    return {
      category: "quota_exceeded",
      httpStatus: 429,
      upstreamStatus: status,
      upstreamCode: code,
      retryable: true,
      userMessage:
        "Gemini API quota or rate limit reached. Please wait a moment and try again.",
      safeLogMessage,
    };
  }

  if (
    status === 503 ||
    status === 502 ||
    status === 500 ||
    /unavailable|high demand|overloaded|internal error|service unavailable/i.test(
      combined,
    )
  ) {
    return {
      category: "service_unavailable",
      httpStatus: 503,
      upstreamStatus: status,
      upstreamCode: code,
      retryable: true,
      userMessage:
        "Gemini AI is temporarily experiencing high demand. Please retry in a few seconds or enter the transaction manually.",
      safeLogMessage,
    };
  }

  if (
    status === 404 ||
    /not_found|model.*not found|is not supported for generatecontent|unsupported model/i.test(
      combined,
    )
  ) {
    return {
      category: "model_unavailable",
      httpStatus: 502,
      upstreamStatus: status,
      upstreamCode: code,
      retryable: false,
      userMessage:
        "Configured Gemini model is unavailable or unsupported. Please check GEMINI_MODEL configuration.",
      safeLogMessage,
    };
  }

  if (
    status === 400 ||
    /invalid_argument|unable to process input image|unsupported mime|image.*too large|bad request/i.test(
      combined,
    )
  ) {
    return {
      category: "invalid_request",
      httpStatus: 400,
      upstreamStatus: status,
      upstreamCode: code,
      retryable: false,
      userMessage:
        "The uploaded image could not be processed by Gemini AI. Please try a clearer PNG, JPG, or WebP screenshot.",
      safeLogMessage,
    };
  }

  if (
    /fetch failed|econnreset|enotfound|econnrefused|etimedout|network/i.test(
      combined,
    )
  ) {
    return {
      category: "network_error",
      httpStatus: 503,
      upstreamStatus: status,
      upstreamCode: code,
      retryable: true,
      userMessage:
        "Unable to reach Gemini AI due to a temporary network error. Please retry or enter the transaction manually.",
      safeLogMessage,
    };
  }

  return {
    category: "unknown_error",
    httpStatus: 503,
    upstreamStatus: status,
    upstreamCode: code,
    retryable: false,
    userMessage:
      "AI screenshot extraction is temporarily unavailable. You can still record the transaction manually.",
    safeLogMessage,
  };
}

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (info: {
    attempt: number;
    delayMs: number;
    classified: ClassifiedScanError;
  }) => void;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withTransientRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES);
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const sleep = options.sleep ?? defaultSleep;

  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      return await fn(attempt);
    } catch (err) {
      const classified = classifyGeminiError(err);
      if (!classified.retryable || attempt > maxRetries) {
        throw err;
      }

      const expDelay = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      const jitter = Math.floor(Math.random() * 250);
      const delayMs = expDelay + jitter;

      options.onRetry?.({ attempt, delayMs, classified });
      await sleep(delayMs);
    }
  }
}

