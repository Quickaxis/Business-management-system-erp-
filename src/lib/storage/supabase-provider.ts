import {
  classifySupabaseStorageError,
  evaluateStorageConfiguration,
  type StorageHealthStatus,
} from "./provider-config.ts";
import type { R2ErrorCode } from "../r2/storage-validation.ts";

export interface SupabaseStorageBucketInfo {
  id: string;
  name?: string;
  public: boolean;
  file_size_limit?: number | null;
}

export interface SupabaseBucketFileApiLike {
  upload(
    path: string,
    fileBody: Uint8Array,
    fileOptions?: { contentType?: string; upsert?: boolean; cacheControl?: string },
  ): Promise<{ data: { path: string } | null; error: unknown }>;
  createSignedUploadUrl(
    path: string,
    options?: { upsert?: boolean },
  ): Promise<{
    data: { signedUrl: string; token: string; path: string } | null;
    error: unknown;
  }>;
  createSignedUrl(
    path: string,
    expiresIn: number,
    options?: { download?: string | boolean },
  ): Promise<{ data: { signedUrl: string } | null; error: unknown }>;
  download(
    path: string,
    options?: Record<string, unknown>,
    parameters?: { signal?: AbortSignal },
  ): Promise<{ data: Blob | null; error: unknown }>;
  info?(path: string): Promise<{
    data: { size?: number; contentType?: string; content_type?: string } | null;
    error: unknown;
  }>;
  exists?(path: string): Promise<{ data: boolean; error: unknown }>;
  remove(paths: string[]): Promise<{ data: unknown[] | null; error: unknown }>;
}

export interface SupabaseStorageClientLike {
  getBucket(
    id: string,
  ): Promise<{ data: SupabaseStorageBucketInfo | null; error: unknown }>;
  from(id: string): SupabaseBucketFileApiLike;
}

export async function probeSupabaseBucketHealthWithClient({
  env,
  storageClient,
}: {
  env: Record<string, string | undefined>;
  storageClient: SupabaseStorageClientLike | null;
}): Promise<StorageHealthStatus> {
  const cfg = evaluateStorageConfiguration(env);

  if (!cfg.configured) {
    return {
      activeProvider: "supabase",
      providerLabel: "Supabase Storage",
      bucketId: cfg.bucketId || null,
      configured: false,
      validConfig: false,
      missingEnvVars: cfg.missingEnvVars,
      status: "not_configured",
      bucketReachable: false,
      uploadDownloadAvailable: false,
      latencyMs: null,
      lastVerifiedAt: null,
      errorMessage: cfg.configError,
    };
  }

  if (!cfg.valid || !storageClient) {
    return {
      activeProvider: "supabase",
      providerLabel: "Supabase Storage",
      bucketId: cfg.bucketId || null,
      configured: true,
      validConfig: false,
      missingEnvVars: cfg.missingEnvVars,
      status: "invalid_config",
      bucketReachable: false,
      uploadDownloadAvailable: false,
      latencyMs: null,
      lastVerifiedAt: null,
      errorMessage: cfg.configError,
    };
  }

  const started = Date.now();
  try {
    const { data, error } = await storageClient.getBucket(cfg.bucketId);
    const latencyMs = Date.now() - started;

    if (error || !data) {
      const classified = classifySupabaseStorageError(
        error ?? new Error("Bucket not found"),
      );
      return {
        activeProvider: "supabase",
        providerLabel: "Supabase Storage",
        bucketId: cfg.bucketId,
        configured: true,
        validConfig: true,
        missingEnvVars: [],
        status:
          classified.code === "BUCKET_MISSING"
            ? "bucket_missing"
            : classified.code === "AUTH_ERROR"
              ? "auth_error"
              : "unreachable",
        bucketReachable: false,
        uploadDownloadAvailable: false,
        latencyMs,
        lastVerifiedAt: new Date().toISOString(),
        errorMessage: classified.userMessage,
      };
    }

    if (data.public) {
      return {
        activeProvider: "supabase",
        providerLabel: "Supabase Storage",
        bucketId: cfg.bucketId,
        configured: true,
        validConfig: false,
        missingEnvVars: [],
        status: "invalid_config",
        bucketReachable: true,
        uploadDownloadAvailable: false,
        latencyMs,
        lastVerifiedAt: new Date().toISOString(),
        errorMessage:
          "Security check failed: Supabase Storage bucket must remain private (public = false).",
      };
    }

    return {
      activeProvider: "supabase",
      providerLabel: "Supabase Storage",
      bucketId: cfg.bucketId,
      configured: true,
      validConfig: true,
      missingEnvVars: [],
      status: "connected",
      bucketReachable: true,
      uploadDownloadAvailable: true,
      latencyMs,
      lastVerifiedAt: new Date().toISOString(),
      errorMessage: null,
    };
  } catch (err) {
    const classified = classifySupabaseStorageError(err);
    return {
      activeProvider: "supabase",
      providerLabel: "Supabase Storage",
      bucketId: cfg.bucketId,
      configured: true,
      validConfig: true,
      missingEnvVars: [],
      status:
        classified.code === "BUCKET_MISSING"
          ? "bucket_missing"
          : classified.code === "AUTH_ERROR"
            ? "auth_error"
            : "unreachable",
      bucketReachable: false,
      uploadDownloadAvailable: false,
      latencyMs: Date.now() - started,
      lastVerifiedAt: new Date().toISOString(),
      errorMessage: classified.userMessage,
    };
  }
}

export async function putSupabaseObjectWithClient({
  storageClient,
  bucketId,
  objectKey,
  body,
  contentType,
}: {
  storageClient: SupabaseStorageClientLike;
  bucketId: string;
  objectKey: string;
  body: Uint8Array;
  contentType: string;
}): Promise<
  { ok: true } | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  try {
    const { error } = await storageClient
      .from(bucketId)
      .upload(objectKey.replace(/^\/+/, ""), body, {
        contentType,
        upsert: false,
        cacheControl: "0",
      });

    if (error) {
      const classified = classifySupabaseStorageError(error);
      return {
        ok: false,
        code: classified.code,
        error: classified.userMessage,
        httpStatus: classified.httpStatus,
      };
    }

    return { ok: true };
  } catch (err) {
    const classified = classifySupabaseStorageError(err);
    return {
      ok: false,
      code: classified.code,
      error: classified.userMessage,
      httpStatus: classified.httpStatus,
    };
  }
}

export async function headSupabaseObjectWithClient({
  storageClient,
  bucketId,
  objectKey,
}: {
  storageClient: SupabaseStorageClientLike;
  bucketId: string;
  objectKey: string;
}): Promise<
  | { ok: true; contentLength: number; contentType: string | null }
  | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  const cleanKey = objectKey.replace(/^\/+/, "");
  const bucket = storageClient.from(bucketId);

  try {
    if (typeof bucket.info === "function") {
      const { data, error } = await bucket.info(cleanKey);
      if (!error && data) {
        return {
          ok: true,
          contentLength: Number(data.size ?? 0),
          contentType:
            typeof data.contentType === "string"
              ? data.contentType
              : typeof data.content_type === "string"
                ? data.content_type
                : null,
        };
      }
      if (error) {
        const classified = classifySupabaseStorageError(error);
        return {
          ok: false,
          code: classified.code,
          error: classified.userMessage,
          httpStatus: classified.httpStatus,
        };
      }
    }

    if (typeof bucket.exists === "function") {
      const { data: found, error } = await bucket.exists(cleanKey);
      if (error || !found) {
        const classified = classifySupabaseStorageError(
          error ?? new Error("Object not found"),
        );
        return {
          ok: false,
          code: error ? classified.code : "OBJECT_NOT_FOUND",
          error: classified.userMessage,
          httpStatus: error ? classified.httpStatus : 404,
        };
      }
      return { ok: true, contentLength: 0, contentType: null };
    }

    const { data, error } = await bucket.download(cleanKey);
    if (error || !data) {
      const classified = classifySupabaseStorageError(
        error ?? new Error("Object not found"),
      );
      return {
        ok: false,
        code: classified.code,
        error: classified.userMessage,
        httpStatus: classified.httpStatus,
      };
    }

    return {
      ok: true,
      contentLength: data.size,
      contentType: data.type || null,
    };
  } catch (err) {
    const classified = classifySupabaseStorageError(err);
    return {
      ok: false,
      code: classified.code,
      error: classified.userMessage,
      httpStatus: classified.httpStatus,
    };
  }
}

export async function getSupabaseObjectStreamWithClient({
  storageClient,
  bucketId,
  objectKey,
  timeoutMs = 20_000,
}: {
  storageClient: SupabaseStorageClientLike;
  bucketId: string;
  objectKey: string;
  timeoutMs?: number;
}): Promise<
  | {
      ok: true;
      stream: ReadableStream<Uint8Array> | Uint8Array;
      contentLength: number | null;
      contentType: string | null;
    }
  | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  try {
    const cleanKey = objectKey.replace(/^\/+/, "");
    const { data, error } = await storageClient
      .from(bucketId)
      .download(cleanKey, undefined, { signal: AbortSignal.timeout(timeoutMs) });

    if (error || !data) {
      const classified = classifySupabaseStorageError(
        error ?? new Error("Object not found"),
      );
      return {
        ok: false,
        code: classified.code,
        error: classified.userMessage,
        httpStatus: classified.httpStatus,
      };
    }

    return {
      ok: true,
      stream: data.stream() as ReadableStream<Uint8Array>,
      contentLength: typeof data.size === "number" ? data.size : null,
      contentType: data.type || null,
    };
  } catch (err) {
    const classified = classifySupabaseStorageError(err);
    return {
      ok: false,
      code: classified.code,
      error: classified.userMessage,
      httpStatus: classified.httpStatus,
    };
  }
}

export async function getSupabaseObjectHeaderBytesWithClient({
  storageClient,
  bucketId,
  objectKey,
  maxBytes = 64,
}: {
  storageClient: SupabaseStorageClientLike;
  bucketId: string;
  objectKey: string;
  maxBytes?: number;
}): Promise<
  | { ok: true; bytes: Uint8Array; totalSize: number }
  | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  try {
    const cleanKey = objectKey.replace(/^\/+/, "");
    const { data, error } = await storageClient
      .from(bucketId)
      .download(cleanKey, undefined, { signal: AbortSignal.timeout(10_000) });

    if (error || !data) {
      const classified = classifySupabaseStorageError(
        error ?? new Error("Object not found"),
      );
      return {
        ok: false,
        code: classified.code,
        error: classified.userMessage,
        httpStatus: classified.httpStatus,
      };
    }

    const totalSize = data.size;
    const slicedBlob = data.slice(0, maxBytes);
    const bytes = new Uint8Array(await slicedBlob.arrayBuffer());
    return { ok: true, bytes, totalSize };
  } catch (err) {
    const classified = classifySupabaseStorageError(err);
    return {
      ok: false,
      code: classified.code,
      error: classified.userMessage,
      httpStatus: classified.httpStatus,
    };
  }
}

export async function createSupabaseSignedUploadWithClient({
  storageClient,
  bucketId,
  objectKey,
}: {
  storageClient: SupabaseStorageClientLike;
  bucketId: string;
  objectKey: string;
}): Promise<
  | { ok: true; signedUrl: string; token: string; path: string }
  | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  try {
    const cleanKey = objectKey.replace(/^\/+/, "");
    const { data, error } = await storageClient
      .from(bucketId)
      .createSignedUploadUrl(cleanKey, { upsert: false });

    if (error || !data) {
      const classified = classifySupabaseStorageError(
        error ?? new Error("Unable to create signed upload URL"),
      );
      return {
        ok: false,
        code: classified.code,
        error: classified.userMessage,
        httpStatus: classified.httpStatus,
      };
    }

    return {
      ok: true,
      signedUrl: data.signedUrl,
      token: data.token,
      path: data.path,
    };
  } catch (err) {
    const classified = classifySupabaseStorageError(err);
    return {
      ok: false,
      code: classified.code,
      error: classified.userMessage,
      httpStatus: classified.httpStatus,
    };
  }
}

export async function createSupabaseSignedDownloadWithClient({
  storageClient,
  bucketId,
  objectKey,
  expiresSeconds = 60,
  downloadFileName,
}: {
  storageClient: SupabaseStorageClientLike;
  bucketId: string;
  objectKey: string;
  expiresSeconds?: number;
  downloadFileName?: string;
}): Promise<
  | { ok: true; signedUrl: string }
  | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  try {
    const boundedExpiry = Math.max(15, Math.min(300, Math.floor(expiresSeconds)));
    const { data, error } = await storageClient
      .from(bucketId)
      .createSignedUrl(objectKey.replace(/^\/+/, ""), boundedExpiry, {
        ...(downloadFileName ? { download: downloadFileName } : {}),
      });

    if (error || !data?.signedUrl) {
      const classified = classifySupabaseStorageError(
        error ?? new Error("Unable to create signed download URL"),
      );
      return {
        ok: false,
        code: classified.code,
        error: classified.userMessage,
        httpStatus: classified.httpStatus,
      };
    }

    return { ok: true, signedUrl: data.signedUrl };
  } catch (err) {
    const classified = classifySupabaseStorageError(err);
    return {
      ok: false,
      code: classified.code,
      error: classified.userMessage,
      httpStatus: classified.httpStatus,
    };
  }
}

export async function deleteSupabaseObjectWithClient({
  storageClient,
  bucketId,
  objectKey,
  allowEmptyDataAsAbsent = true,
}: {
  storageClient: SupabaseStorageClientLike;
  bucketId: string;
  objectKey: string;
  allowEmptyDataAsAbsent?: boolean;
}): Promise<
  | { ok: true; alreadyAbsent: boolean }
  | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  try {
    const cleanKey = objectKey.replace(/^\/+/, "");
    const { data, error } = await storageClient.from(bucketId).remove([cleanKey]);

    if (error) {
      const classified = classifySupabaseStorageError(error);
      if (classified.code === "OBJECT_NOT_FOUND") {
        return { ok: true, alreadyAbsent: true };
      }
      return {
        ok: false,
        code: classified.code,
        error: classified.userMessage,
        httpStatus: classified.httpStatus,
      };
    }

    const removedCount = Array.isArray(data) ? data.length : 0;
    if (removedCount === 0 && !allowEmptyDataAsAbsent) {
      return {
        ok: false,
        code: "AUTH_ERROR",
        error:
          "Storage object removal could not be confirmed under user-session RLS (requires SUPABASE_SERVICE_ROLE_KEY for aged or teammate-uploaded cleanup); queued for retry.",
        httpStatus: 403,
      };
    }
    return { ok: true, alreadyAbsent: removedCount === 0 };
  } catch (err) {
    const classified = classifySupabaseStorageError(err);
    if (classified.code === "OBJECT_NOT_FOUND") {
      return { ok: true, alreadyAbsent: true };
    }
    return {
      ok: false,
      code: classified.code,
      error: classified.userMessage,
      httpStatus: classified.httpStatus,
    };
  }
}

