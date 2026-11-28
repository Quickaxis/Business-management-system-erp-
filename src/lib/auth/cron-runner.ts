import { createHash, timingSafeEqual } from "node:crypto";

export const CRON_NO_STORE_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
} as const;

export interface CronRpcError {
  message?: string;
  code?: string;
}

export interface CronRpcResult {
  data: Record<string, unknown> | null;
  error: CronRpcError | null;
}

export interface CronAdminClientLike {
  rpc: (
    fn: string,
    args?: Record<string, unknown>,
  ) => PromiseLike<CronRpcResult>;
}

export interface CronCatchUpOptions {
  /** Maximum RPC passes per HTTP invocation (bounds work on missed-run backlog). */
  maxPasses?: number;
  /** Wall-clock budget in milliseconds before stopping catch-up early. */
  maxDurationMs?: number;
  /** Numeric progress field in RPC result; stops immediately when <= 0. */
  progressField?: string;
}

export interface ExecuteCronJobOptions {
  rpcName: string;
  rpcArgs?: Record<string, unknown>;
  label: string;
  catchUp?: CronCatchUpOptions;
  env?: Record<string, string | undefined>;
  createAdminClient: (url: string, serviceRoleKey: string) => CronAdminClientLike;
  logger?: Pick<Console, "info" | "warn" | "error">;
  now?: () => number;
}

export interface CronExecutionOutcome {
  status: 200 | 401 | 500 | 503;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function sha256Digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Constant-time Bearer token comparison using fixed-width SHA-256 digests so
 * secret length differences do not create timing side-channels.
 */
export function verifyCronBearerSecret(
  authHeader: string | null,
  expectedSecret: string,
): boolean {
  const expected = expectedSecret.trim();
  if (!expected || !authHeader || !authHeader.startsWith("Bearer ")) {
    return false;
  }
  const provided = authHeader.slice(7).trim();
  if (!provided) {
    return false;
  }
  return timingSafeEqual(sha256Digest(provided), sha256Digest(expected));
}

function toFiniteNonNegativeInt(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.trunc(num) : 0;
}

function sanitizeCronErrorText(raw: string | undefined): string {
  if (!raw) return "Unknown RPC failure";
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/https?:\/\/[^\s]+/gi, "[REDACTED_URL]")
    .slice(0, 200);
}

/**
 * Shared fail-closed cron runner supporting bounded idempotent catch-up passes,
 * sanitized errors, and structured server observability logs without leaking secrets.
 */
export async function executeCronJobWithClient(
  authorizationHeader: string | null,
  options: ExecuteCronJobOptions,
): Promise<CronExecutionOutcome> {
  const env = options.env ?? process.env;
  const logger = options.logger ?? console;
  const now = options.now ?? Date.now;
  const startedAt = now();

  const cronSecret = env.CRON_SECRET?.trim();
  if (!cronSecret) {
    return {
      status: 503,
      headers: { ...CRON_NO_STORE_HEADERS },
      body: {
        error: `${options.label} scheduler secret (CRON_SECRET) is not configured.`,
      },
    };
  }

  if (!verifyCronBearerSecret(authorizationHeader, cronSecret)) {
    logger.warn("[cron] Rejected unauthorized request", {
      job: options.label,
      rpcName: options.rpcName,
    });
    return {
      status: 401,
      headers: { ...CRON_NO_STORE_HEADERS },
      body: { error: "Unauthorized" },
    };
  }

  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const publishableKey = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!supabaseUrl || !publishableKey || !serviceRoleKey) {
    return {
      status: 503,
      headers: { ...CRON_NO_STORE_HEADERS },
      body: {
        error:
          "Server scheduler credentials are incomplete (requires NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, and server-only SUPABASE_SERVICE_ROLE_KEY, or run pg_cron in Supabase directly).",
      },
    };
  }

  const adminClient = options.createAdminClient(supabaseUrl, serviceRoleKey);
  const catchUpEnabled = Boolean(options.catchUp);
  const maxPasses = catchUpEnabled
    ? Math.max(1, Math.min(10, Math.trunc(options.catchUp?.maxPasses ?? 5)))
    : 1;
  const maxDurationMs = catchUpEnabled
    ? Math.max(1000, Math.min(55_000, Math.trunc(options.catchUp?.maxDurationMs ?? 25_000)))
    : 25_000;
  const progressField = options.catchUp?.progressField ?? "generated";

  let passesCompleted = 0;
  let totalGenerated = 0;
  let totalSkipped = 0;
  let totalFailed = 0;
  let concurrentSkip = false;
  let lastData: Record<string, unknown> = {};
  let hasMoreEstimated = false;

  for (let pass = 1; pass <= maxPasses; pass += 1) {
    let rpcRes: CronRpcResult;
    try {
      rpcRes = await adminClient.rpc(options.rpcName, options.rpcArgs ?? {});
    } catch (err) {
      const msg = sanitizeCronErrorText(
        err instanceof Error ? err.message : String(err ?? "Unexpected error"),
      );
      logger.error("[cron] RPC transport exception", {
        job: options.label,
        rpcName: options.rpcName,
        pass,
        passesCompleted,
        generatedBeforeError: totalGenerated,
        skippedBeforeError: totalSkipped,
        failedBeforeError: totalFailed,
        error: msg,
        durationMs: Math.max(0, now() - startedAt),
      });
      return {
        status: 500,
        headers: { ...CRON_NO_STORE_HEADERS },
        body: {
          error: `Failed to execute ${options.label} cron batch.`,
          partialProgress:
            passesCompleted > 0
              ? {
                  passesCompleted,
                  generated: totalGenerated,
                  skipped: totalSkipped,
                  failed: totalFailed,
                }
              : null,
        },
      };
    }

    if (rpcRes.error) {
      logger.error("[cron] RPC execution error", {
        job: options.label,
        rpcName: options.rpcName,
        pass,
        passesCompleted,
        generatedBeforeError: totalGenerated,
        skippedBeforeError: totalSkipped,
        failedBeforeError: totalFailed,
        code: rpcRes.error.code ?? null,
        error: sanitizeCronErrorText(rpcRes.error.message),
        durationMs: Math.max(0, now() - startedAt),
      });
      return {
        status: 500,
        headers: { ...CRON_NO_STORE_HEADERS },
        body: {
          error: `Failed to execute ${options.label} cron batch.`,
          partialProgress:
            passesCompleted > 0
              ? {
                  passesCompleted,
                  generated: totalGenerated,
                  skipped: totalSkipped,
                  failed: totalFailed,
                }
              : null,
        },
      };
    }

    passesCompleted = pass;
    const rowData =
      rpcRes.data && typeof rpcRes.data === "object" ? rpcRes.data : {};
    lastData = rowData;
    if (rowData.concurrent_skip === true) {
      concurrentSkip = true;
    }

    if (!catchUpEnabled) {
      break;
    }

    const passGenerated = toFiniteNonNegativeInt(rowData[progressField]);
    const passSkipped = toFiniteNonNegativeInt(rowData.skipped);
    const passFailed = toFiniteNonNegativeInt(rowData.failed);
    totalGenerated += passGenerated;
    totalSkipped += passSkipped;
    totalFailed += passFailed;

    // Stop immediately if concurrent invocation already holds lock or no forward progress occurred
    if (rowData.concurrent_skip === true || passGenerated <= 0) {
      break;
    }

    if (pass >= maxPasses || now() - startedAt >= maxDurationMs) {
      hasMoreEstimated = true;
      break;
    }
  }

  const durationMs = Math.max(0, now() - startedAt);
  const aggregatedResult = catchUpEnabled
    ? {
        ...lastData,
        [progressField]: totalGenerated,
        skipped: totalSkipped,
        failed: totalFailed,
        passes: passesCompleted,
        caughtUp: !hasMoreEstimated,
      }
    : lastData;

  if (totalFailed > 0) {
    logger.error("[cron] Batch completed with row-level failures", {
      job: options.label,
      rpcName: options.rpcName,
      passes: passesCompleted,
      durationMs,
      result: aggregatedResult,
    });
  } else if (totalSkipped > 0 || hasMoreEstimated || concurrentSkip) {
    logger.warn("[cron] Batch completed with skips, overlap guard, or remaining backlog", {
      job: options.label,
      rpcName: options.rpcName,
      passes: passesCompleted,
      durationMs,
      result: aggregatedResult,
    });
  } else {
    logger.info("[cron] Batch completed", {
      job: options.label,
      rpcName: options.rpcName,
      passes: passesCompleted,
      durationMs,
      result: aggregatedResult,
    });
  }

  return {
    status: 200,
    headers: { ...CRON_NO_STORE_HEADERS },
    body: {
      ok: true,
      result: aggregatedResult,
      meta: {
        job: options.label,
        passes: passesCompleted,
        durationMs,
      },
    },
  };
}
