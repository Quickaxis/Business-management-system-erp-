import {
  getMissingR2EnvVarsFromSource,
  validateR2EnvironmentConfig,
} from "../r2/storage-validation.ts";

export type StorageProviderId = "supabase" | "r2";

export const DEFAULT_STORAGE_PROVIDER: StorageProviderId = "supabase";
export const DEFAULT_SUPABASE_STORAGE_BUCKET = "business-erp-vault";

export type StorageHealthState =
  | "not_configured"
  | "invalid_config"
  | "connected"
  | "auth_error"
  | "bucket_missing"
  | "unreachable";

export interface StorageHealthStatus {
  activeProvider: StorageProviderId;
  providerLabel: string;
  bucketId: string | null;
  configured: boolean;
  validConfig: boolean;
  missingEnvVars: string[];
  status: StorageHealthState;
  bucketReachable: boolean;
  uploadDownloadAvailable: boolean;
  latencyMs: number | null;
  lastVerifiedAt: string | null;
  errorMessage: string | null;
}

export interface StorageProviderResolution {
  provider: StorageProviderId;
  providerLabel: string;
  explicitValue: string | null;
  valid: boolean;
  bucketId: string;
  configured: boolean;
  missingEnvVars: string[];
  configError: string | null;
}

export function getStorageProviderLabel(provider: StorageProviderId): string {
  return provider === "r2" ? "Cloudflare R2" : "Supabase Storage";
}

export function resolveSupabaseStorageBucket(
  env: Record<string, string | undefined> = process.env,
): string {
  return env.SUPABASE_STORAGE_BUCKET?.trim() || DEFAULT_SUPABASE_STORAGE_BUCKET;
}

export function resolveActiveStorageProvider(
  env: Record<string, string | undefined> = process.env,
): {
  provider: StorageProviderId;
  explicitValue: string | null;
  valid: boolean;
  error: string | null;
} {
  const raw = env.STORAGE_PROVIDER?.trim().toLowerCase() ?? "";
  if (!raw || raw === "supabase") {
    return {
      provider: "supabase",
      explicitValue: raw || null,
      valid: true,
      error: null,
    };
  }
  if (raw === "r2") {
    return {
      provider: "r2",
      explicitValue: "r2",
      valid: true,
      error: null,
    };
  }
  return {
    provider: "supabase",
    explicitValue: raw,
    valid: false,
    error: `Unsupported STORAGE_PROVIDER "${raw}". Use "supabase" (default) or "r2".`,
  };
}

export function isValidSupabaseBucketId(bucketId: string): boolean {
  return (
    /^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/.test(bucketId) &&
    !bucketId.includes("..")
  );
}

/**
 * Evaluates active storage configuration strictly for the chosen provider:
 * - When `STORAGE_PROVIDER=supabase` (or unset): requires Supabase URL & publishable key + valid bucket ID,
 *   and NEVER requires any `R2_*` credentials.
 * - When `STORAGE_PROVIDER=r2`: validates all 5 `R2_*` credentials & HTTPS endpoint.
 */
export function evaluateStorageConfiguration(
  env: Record<string, string | undefined> = process.env,
): StorageProviderResolution {
  const selection = resolveActiveStorageProvider(env);
  const bucketId = resolveSupabaseStorageBucket(env);

  if (!selection.valid) {
    return {
      provider: selection.provider,
      providerLabel: getStorageProviderLabel(selection.provider),
      explicitValue: selection.explicitValue,
      valid: false,
      bucketId,
      configured: true,
      missingEnvVars: [],
      configError: selection.error,
    };
  }

  if (selection.provider === "r2") {
    const r2Val = validateR2EnvironmentConfig(env);
    return {
      provider: "r2",
      providerLabel: "Cloudflare R2",
      explicitValue: "r2",
      valid: r2Val.valid,
      bucketId: r2Val.config?.bucketName ?? (env.R2_BUCKET_NAME?.trim() || ""),
      configured: r2Val.configured,
      missingEnvVars: r2Val.missingEnvVars.length
        ? r2Val.missingEnvVars
        : getMissingR2EnvVarsFromSource(env),
      configError: r2Val.configError,
    };
  }

  const missingSupabaseVars: string[] = [];
  if (!env.NEXT_PUBLIC_SUPABASE_URL?.trim()) {
    missingSupabaseVars.push("NEXT_PUBLIC_SUPABASE_URL");
  }
  if (!env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim()) {
    missingSupabaseVars.push("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  }

  if (missingSupabaseVars.length > 0) {
    return {
      provider: "supabase",
      providerLabel: "Supabase Storage",
      explicitValue: selection.explicitValue,
      valid: false,
      bucketId,
      configured: false,
      missingEnvVars: missingSupabaseVars,
      configError: `Missing Supabase environment variables: ${missingSupabaseVars.join(", ")}.`,
    };
  }

  if (!isValidSupabaseBucketId(bucketId)) {
    return {
      provider: "supabase",
      providerLabel: "Supabase Storage",
      explicitValue: selection.explicitValue,
      valid: false,
      bucketId,
      configured: true,
      missingEnvVars: [],
      configError:
        "SUPABASE_STORAGE_BUCKET must be a valid lowercase bucket identifier (e.g. business-erp-vault).",
    };
  }

  return {
    provider: "supabase",
    providerLabel: "Supabase Storage",
    explicitValue: selection.explicitValue,
    valid: true,
    bucketId,
    configured: true,
    missingEnvVars: [],
    configError: null,
  };
}

export function sanitizeStorageErrorMessage(rawMessage: string): string {
  return rawMessage
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/token=[^&\s]+/gi, "token=[REDACTED]")
    .replace(/X-Amz-[^&\s]+/gi, "[REDACTED]")
    .replace(/https?:\/\/[^\s]+/gi, "[STORAGE_ENDPOINT]")
    .slice(0, 220);
}

export function classifySupabaseStorageError(error: unknown): {
  code:
    | "BUCKET_MISSING"
    | "OBJECT_NOT_FOUND"
    | "AUTH_ERROR"
    | "TIMEOUT"
    | "NETWORK_ERROR"
    | "STORAGE_ERROR";
  userMessage: string;
  httpStatus: number;
} {
  const errObj =
    error && typeof error === "object"
      ? (error as {
          message?: unknown;
          status?: unknown;
          statusCode?: unknown;
          code?: unknown;
          name?: unknown;
        })
      : {};
  const status = Number(errObj.status ?? errObj.statusCode ?? 0);
  const codeStr = String(errObj.code ?? errObj.name ?? "");
  const message =
    error instanceof Error
      ? error.message
      : typeof errObj.message === "string"
        ? errObj.message
        : String(error ?? "Unexpected Supabase Storage error.");
  const combined = `${codeStr} ${message}`;

  if (
    /bucket not found|NoSuchBucket/i.test(combined) ||
    (status === 404 && /bucket/i.test(combined))
  ) {
    return {
      code: "BUCKET_MISSING",
      userMessage:
        "Private Supabase Storage bucket was not found. Apply migration 018 and verify bucket configuration.",
      httpStatus: 503,
    };
  }

  if (
    /NoSuchKey|Object not found|not_found/i.test(combined) ||
    status === 404
  ) {
    return {
      code: "OBJECT_NOT_FOUND",
      userMessage: "Stored file object could not be found in private storage.",
      httpStatus: 404,
    };
  }

  if (
    /row-level security|AccessDenied|Unauthorized|InvalidJWT|permission/i.test(
      combined,
    ) ||
    status === 401 ||
    status === 403
  ) {
    return {
      code: "AUTH_ERROR",
      userMessage:
        "Storage access denied by Supabase permissions or workspace security policy.",
      httpStatus: 403,
    };
  }

  if (/AbortError|TimeoutError|timed?\s*out/i.test(combined)) {
    return {
      code: "TIMEOUT",
      userMessage: "Supabase Storage request timed out. Please try again.",
      httpStatus: 504,
    };
  }

  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|network/i.test(combined)) {
    return {
      code: "NETWORK_ERROR",
      userMessage: "Supabase Storage service is temporarily unreachable.",
      httpStatus: 503,
    };
  }

  return {
    code: "STORAGE_ERROR",
    userMessage: `Storage error: ${sanitizeStorageErrorMessage(message)}`,
    httpStatus: 502,
  };
}

