import "server-only";
import crypto from "crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  deleteR2ObjectWithClient,
  getR2ObjectHeaderBytesWithClient,
  getR2ObjectStreamWithClient,
  headR2ObjectWithClient,
  probeR2BucketHealthWithClient,
  putR2ObjectWithClient,
  type R2S3ClientLike,
} from "@/lib/r2/s3-operations";
import {
  type R2Config,
  type R2ErrorCode,
  type R2StorageHealthStatus,
  validateR2EnvironmentConfig,
} from "@/lib/r2/storage-validation";

export {
  buildWorkspaceObjectKey,
  classifyR2Error,
  getMissingR2EnvVarsFromSource,
  inspectFileSignature,
  isValidWorkspaceObjectKey,
  normalizeR2MimeType,
  R2_ALLOWED_DOCUMENT_CATEGORIES,
  R2_ALLOWED_EXTENSIONS,
  R2_ALLOWED_MIME_TYPES,
  R2_DIRECT_SERVER_UPLOAD_MAX_BYTES,
  R2_MAX_FILE_BYTES,
  R2_REQUIRED_ENV_VARS,
  R2_SAFE_INLINE_MIME_TYPES,
  resolveDownloadHeaders,
  sanitizeR2ErrorMessage,
  sanitizeStorageFileName,
  validateR2EnvironmentConfig,
  validateUploadFileMetadata,
} from "@/lib/r2/storage-validation";

export type {
  R2Config,
  R2EnvValidationResult,
  R2ErrorCode,
  R2HealthState,
  R2StorageHealthStatus,
} from "@/lib/r2/storage-validation";

export type { R2S3ClientLike } from "@/lib/r2/s3-operations";

const DEFAULT_HEALTH_CACHE_TTL_MS = 30_000;

interface CachedR2Runtime {
  fingerprint: string;
  client: S3Client;
  healthCache: {
    fingerprint: string;
    checkedAtMs: number;
    snapshot: R2StorageHealthStatus;
  } | null;
}

const globalForR2 = globalThis as unknown as {
  __businessOsR2Runtime?: CachedR2Runtime;
};

export function getMissingR2EnvVars(): string[] {
  return validateR2EnvironmentConfig(process.env).missingEnvVars;
}

export function isR2Configured(): boolean {
  return validateR2EnvironmentConfig(process.env).valid;
}

export function getR2Config(): R2Config | null {
  return validateR2EnvironmentConfig(process.env).config;
}

function getConfigFingerprint(cfg: R2Config): string {
  return crypto
    .createHash("sha256")
    .update(
      `${cfg.accountId}|${cfg.endpoint}|${cfg.bucketName}|${cfg.accessKeyId}|${cfg.secretAccessKey}`,
    )
    .digest("hex");
}

/**
 * Returns the singleton S3Client bound to Cloudflare R2 (`region: "auto"`).
 * Reuses HTTP keep-alive connections across server actions and route handlers.
 */
export function getR2S3Client(): S3Client {
  const validation = validateR2EnvironmentConfig(process.env);
  if (!validation.valid || !validation.config) {
    throw new Error(
      validation.configError ?? "Cloudflare R2 storage is not configured.",
    );
  }

  const cfg = validation.config;
  const fingerprint = getConfigFingerprint(cfg);
  const existing = globalForR2.__businessOsR2Runtime;

  if (existing && existing.fingerprint === fingerprint) {
    return existing.client;
  }

  const client = new S3Client({
    region: "auto",
    endpoint: cfg.endpoint,
    forcePathStyle: true,
    maxAttempts: 2,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
  });

  globalForR2.__businessOsR2Runtime = {
    fingerprint,
    client,
    healthCache: null,
  };

  return client;
}

export async function createR2PresignedUrl({
  method,
  objectKey,
  expiresSeconds = 120,
  contentType,
  contentLength,
  contentDisposition,
}: {
  method: "GET" | "PUT" | "DELETE";
  objectKey: string;
  expiresSeconds?: number;
  contentType?: string;
  contentLength?: number;
  contentDisposition?: string;
}): Promise<string> {
  const cfg = getR2Config();
  if (!cfg) {
    throw new Error("Cloudflare R2 credentials are not configured.");
  }

  const client = getR2S3Client();
  const cleanKey = objectKey.replace(/^\/+/, "");
  const boundedExpiry = Math.max(15, Math.min(300, Math.floor(expiresSeconds)));

  if (method === "PUT") {
    const command = new PutObjectCommand({
      Bucket: cfg.bucketName,
      Key: cleanKey,
      ...(contentType ? { ContentType: contentType } : {}),
      ...(typeof contentLength === "number" && contentLength > 0
        ? { ContentLength: contentLength }
        : {}),
    });
    return getSignedUrl(client, command, { expiresIn: boundedExpiry });
  }

  if (method === "DELETE") {
    const command = new DeleteObjectCommand({
      Bucket: cfg.bucketName,
      Key: cleanKey,
    });
    return getSignedUrl(client, command, { expiresIn: boundedExpiry });
  }

  const command = new GetObjectCommand({
    Bucket: cfg.bucketName,
    Key: cleanKey,
    ...(contentType ? { ResponseContentType: contentType } : {}),
    ...(contentDisposition
      ? { ResponseContentDisposition: contentDisposition }
      : {}),
  });
  return getSignedUrl(client, command, { expiresIn: boundedExpiry });
}

export interface UploadIntentTokenPayload {
  userId: string;
  workspaceId: string;
  objectKey: string;
  category: string;
  title: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  personId: string | null;
  transactionId: string | null;
  projectId: string | null;
  exp: number;
}

function getUploadTokenSigningKey(): Buffer {
  const cfg = getR2Config();
  const baseSecret =
    cfg?.secretAccessKey ?? process.env.R2_SECRET_ACCESS_KEY?.trim() ?? "";
  return crypto
    .createHmac("sha256", "business-os:r2-upload-intent:v1")
    .update(baseSecret)
    .digest();
}

export function signUploadIntentToken(payload: UploadIntentTokenPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = crypto
    .createHmac("sha256", getUploadTokenSigningKey())
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifyUploadIntentToken(
  token: string,
  expectedUserId: string,
): { ok: true; payload: UploadIntentTokenPayload } | { ok: false; error: string } {
  try {
    const [encoded, sig] = token.split(".");
    if (!encoded || !sig) {
      return { ok: false, error: "Malformed upload authorization token." };
    }

    const expectedSig = crypto
      .createHmac("sha256", getUploadTokenSigningKey())
      .update(encoded)
      .digest("base64url");

    const sigBuf = Buffer.from(sig, "utf8");
    const expectedBuf = Buffer.from(expectedSig, "utf8");
    if (
      sigBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(sigBuf, expectedBuf)
    ) {
      return { ok: false, error: "Upload authorization signature is invalid." };
    }

    const payload = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as UploadIntentTokenPayload;

    if (!payload || typeof payload !== "object") {
      return { ok: false, error: "Upload token payload is empty." };
    }

    if (payload.userId !== expectedUserId) {
      return { ok: false, error: "Upload token belongs to a different user." };
    }

    if (typeof payload.exp !== "number" || Date.now() > payload.exp) {
      return {
        ok: false,
        error: "Upload authorization token has expired. Please retry.",
      };
    }

    return { ok: true, payload };
  } catch {
    return { ok: false, error: "Unable to verify upload authorization token." };
  }
}

export async function verifyR2BucketHealth(options?: {
  forceRefresh?: boolean;
  env?: Record<string, string | undefined>;
  client?: R2S3ClientLike;
}): Promise<R2StorageHealthStatus> {
  const env = options?.env ?? process.env;
  const validation = validateR2EnvironmentConfig(env);
  const usingDefaultEnv = !options?.env && !options?.client;

  if (validation.valid && validation.config && usingDefaultEnv && !options?.forceRefresh) {
    const fingerprint = getConfigFingerprint(validation.config);
    const cached = globalForR2.__businessOsR2Runtime?.healthCache;
    if (
      cached &&
      cached.fingerprint === fingerprint &&
      Date.now() - cached.checkedAtMs < DEFAULT_HEALTH_CACHE_TTL_MS
    ) {
      return cached.snapshot;
    }
  }

  const client =
    options?.client ?? (validation.valid ? getR2S3Client() : null);

  const snapshot = await probeR2BucketHealthWithClient({ env, client });

  if (
    validation.valid &&
    validation.config &&
    usingDefaultEnv &&
    globalForR2.__businessOsR2Runtime
  ) {
    globalForR2.__businessOsR2Runtime.healthCache = {
      fingerprint: getConfigFingerprint(validation.config),
      checkedAtMs: Date.now(),
      snapshot,
    };
  }

  return snapshot;
}

export async function putR2Object(
  params: {
    objectKey: string;
    body: Uint8Array;
    contentType: string;
    contentLength: number;
  },
  deps?: { client?: R2S3ClientLike; bucketName?: string },
): Promise<
  { ok: true } | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  const cfg = getR2Config();
  const bucketName = deps?.bucketName ?? cfg?.bucketName;
  if (!bucketName || (!deps?.client && !cfg)) {
    return {
      ok: false,
      code: "NOT_CONFIGURED",
      error: "Cloudflare R2 storage is not configured.",
      httpStatus: 503,
    };
  }

  return putR2ObjectWithClient({
    client: deps?.client ?? getR2S3Client(),
    bucketName,
    ...params,
  });
}

export async function headR2Object(
  objectKey: string,
  deps?: { client?: R2S3ClientLike; bucketName?: string },
): Promise<
  | { ok: true; contentLength: number; contentType: string | null }
  | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  const cfg = getR2Config();
  const bucketName = deps?.bucketName ?? cfg?.bucketName;
  if (!bucketName || (!deps?.client && !cfg)) {
    return {
      ok: false,
      code: "NOT_CONFIGURED",
      error: "Cloudflare R2 storage is not configured.",
      httpStatus: 503,
    };
  }

  return headR2ObjectWithClient({
    client: deps?.client ?? getR2S3Client(),
    bucketName,
    objectKey,
  });
}

export async function getR2ObjectHeaderBytes(
  objectKey: string,
  maxBytes = 64,
  deps?: { client?: R2S3ClientLike; bucketName?: string },
): Promise<
  | { ok: true; bytes: Uint8Array }
  | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  const cfg = getR2Config();
  const bucketName = deps?.bucketName ?? cfg?.bucketName;
  if (!bucketName || (!deps?.client && !cfg)) {
    return {
      ok: false,
      code: "NOT_CONFIGURED",
      error: "Cloudflare R2 storage is not configured.",
      httpStatus: 503,
    };
  }

  return getR2ObjectHeaderBytesWithClient({
    client: deps?.client ?? getR2S3Client(),
    bucketName,
    objectKey,
    maxBytes,
  });
}

export async function getR2ObjectStream(
  objectKey: string,
  deps?: { client?: R2S3ClientLike; bucketName?: string },
): Promise<
  | {
      ok: true;
      stream: ReadableStream<Uint8Array> | Uint8Array;
      contentLength: number | null;
      contentType: string | null;
    }
  | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  const cfg = getR2Config();
  const bucketName = deps?.bucketName ?? cfg?.bucketName;
  if (!bucketName || (!deps?.client && !cfg)) {
    return {
      ok: false,
      code: "NOT_CONFIGURED",
      error: "Cloudflare R2 storage is not configured.",
      httpStatus: 503,
    };
  }

  return getR2ObjectStreamWithClient({
    client: deps?.client ?? getR2S3Client(),
    bucketName,
    objectKey,
  });
}

export async function deleteR2Object(
  objectKey: string,
  deps?: { client?: R2S3ClientLike; bucketName?: string },
): Promise<
  | { ok: true; alreadyAbsent: boolean }
  | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  const cfg = getR2Config();
  const bucketName = deps?.bucketName ?? cfg?.bucketName;
  if (!bucketName || (!deps?.client && !cfg)) {
    return {
      ok: false,
      code: "NOT_CONFIGURED",
      error: "Cloudflare R2 storage is not configured.",
      httpStatus: 503,
    };
  }

  return deleteR2ObjectWithClient({
    client: deps?.client ?? getR2S3Client(),
    bucketName,
    objectKey,
  });
}
