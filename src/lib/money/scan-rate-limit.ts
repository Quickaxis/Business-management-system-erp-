const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MAX_PER_WINDOW = 10;
const DEFAULT_DAILY_LIMIT = 100;

interface UserRateBucket {
  timestamps: number[];
  dayKey: string;
  dailyCount: number;
}

const globalForScanRateLimit = globalThis as typeof globalThis & {
  __businessOsScanRateBuckets?: Map<string, UserRateBucket>;
};

function getBuckets(): Map<string, UserRateBucket> {
  if (!globalForScanRateLimit.__businessOsScanRateBuckets) {
    globalForScanRateLimit.__businessOsScanRateBuckets = new Map();
  }
  return globalForScanRateLimit.__businessOsScanRateBuckets;
}

function getTodayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function resolveDailyScanLimit(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.GEMINI_DAILY_SCAN_LIMIT?.trim();
  if (!raw) return DEFAULT_DAILY_LIMIT;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_DAILY_LIMIT;
  return Math.min(parsed, 10_000);
}

export function checkAndConsumeScanQuota(params: {
  userId: string;
  nowMs?: number;
  maxPerWindow?: number;
  windowMs?: number;
  dailyLimit?: number;
}): {
  allowed: boolean;
  reason?: string;
  retryAfterSeconds?: number;
  dailyCount: number;
  dailyLimit: number;
} {
  const nowMs = params.nowMs ?? Date.now();
  const windowMs = params.windowMs ?? DEFAULT_WINDOW_MS;
  const maxPerWindow = params.maxPerWindow ?? DEFAULT_MAX_PER_WINDOW;
  const dailyLimit = params.dailyLimit ?? resolveDailyScanLimit();
  const dayKey = getTodayKey(nowMs);

  const buckets = getBuckets();
  const existing = buckets.get(params.userId) ?? {
    timestamps: [],
    dayKey,
    dailyCount: 0,
  };

  if (existing.dayKey !== dayKey) {
    existing.dayKey = dayKey;
    existing.dailyCount = 0;
  }

  existing.timestamps = existing.timestamps.filter((t) => nowMs - t < windowMs);

  if (existing.dailyCount >= dailyLimit) {
    buckets.set(params.userId, existing);
    return {
      allowed: false,
      reason: `Daily AI screenshot scan limit (${dailyLimit}) reached for today.`,
      retryAfterSeconds: 3600,
      dailyCount: existing.dailyCount,
      dailyLimit,
    };
  }

  if (existing.timestamps.length >= maxPerWindow) {
    const oldest = existing.timestamps[0] ?? nowMs;
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((windowMs - (nowMs - oldest)) / 1000),
    );
    buckets.set(params.userId, existing);
    return {
      allowed: false,
      reason: "Too many screenshot scans in a short period. Please wait a moment.",
      retryAfterSeconds,
      dailyCount: existing.dailyCount,
      dailyLimit,
    };
  }

  existing.timestamps.push(nowMs);
  existing.dailyCount += 1;
  buckets.set(params.userId, existing);

  return {
    allowed: true,
    dailyCount: existing.dailyCount,
    dailyLimit,
  };
}

/**
 * Logs only aggregate scan metrics (user prefix, workspace ID, model, HTTP status,
 * duration, daily count) — NEVER screenshots, base64 payloads, prompts, API keys,
 * or full payment identifiers.
 */
export function logSafeScanUsage(params: {
  userId: string;
  workspaceId: string;
  model: string;
  statusCode: number;
  durationMs: number;
  dailyCount: number;
}): void {
  const userPrefix = params.userId.slice(0, 8);
  console.info(
    `[scan-payment] user=${userPrefix} ws=${params.workspaceId.slice(0, 8)} model=${params.model} status=${params.statusCode} durationMs=${params.durationMs} dailyCount=${params.dailyCount}`,
  );
}

