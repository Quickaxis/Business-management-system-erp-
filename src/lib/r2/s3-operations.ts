import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import {
  classifyR2Error,
  type R2ErrorCode,
  type R2StorageHealthStatus,
  validateR2EnvironmentConfig,
} from "./storage-validation.ts";

export interface R2S3ClientLike {
  send(command: unknown, options?: { abortSignal?: AbortSignal }): Promise<unknown>;
}

export const HEALTH_PROBE_TIMEOUT_MS = 5_000;
export const STORAGE_READ_WRITE_TIMEOUT_MS = 20_000;
export const STORAGE_DELETE_TIMEOUT_MS = 10_000;

async function readBodyBytes(body: unknown): Promise<Uint8Array> {
  if (!body) return new Uint8Array(0);
  if (body instanceof Uint8Array) return body;
  if (
    typeof body === "object" &&
    "transformToByteArray" in body &&
    typeof (body as { transformToByteArray?: unknown }).transformToByteArray ===
      "function"
  ) {
    return (
      body as { transformToByteArray: () => Promise<Uint8Array> }
    ).transformToByteArray();
  }
  if (
    typeof body === "object" &&
    "transformToWebStream" in body &&
    typeof (body as { transformToWebStream?: unknown }).transformToWebStream ===
      "function"
  ) {
    const stream = (
      body as { transformToWebStream: () => ReadableStream<Uint8Array> }
    ).transformToWebStream();
    const ab = await new Response(stream).arrayBuffer();
    return new Uint8Array(ab);
  }
  return new Uint8Array(0);
}

export async function probeR2BucketHealthWithClient({
  env,
  client,
}: {
  env: Record<string, string | undefined>;
  client: R2S3ClientLike | null;
}): Promise<R2StorageHealthStatus> {
  const validation = validateR2EnvironmentConfig(env);

  if (!validation.configured) {
    return {
      configured: false,
      validConfig: false,
      missingEnvVars: validation.missingEnvVars,
      status: "not_configured",
      bucketReachable: false,
      uploadDownloadAvailable: false,
      latencyMs: null,
      lastVerifiedAt: null,
      errorMessage: validation.configError,
    };
  }

  if (!validation.valid || !validation.config || !client) {
    return {
      configured: true,
      validConfig: false,
      missingEnvVars: [],
      status: "invalid_config",
      bucketReachable: false,
      uploadDownloadAvailable: false,
      latencyMs: null,
      lastVerifiedAt: null,
      errorMessage: validation.configError,
    };
  }

  const started = Date.now();
  try {
    await client.send(
      new HeadBucketCommand({ Bucket: validation.config.bucketName }),
      { abortSignal: AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS) },
    );

    return {
      configured: true,
      validConfig: true,
      missingEnvVars: [],
      status: "connected",
      bucketReachable: true,
      uploadDownloadAvailable: true,
      latencyMs: Date.now() - started,
      lastVerifiedAt: new Date().toISOString(),
      errorMessage: null,
    };
  } catch (err) {
    const classified = classifyR2Error(err);
    const status =
      classified.code === "AUTH_ERROR"
        ? "auth_error"
        : classified.code === "BUCKET_MISSING"
          ? "bucket_missing"
          : "unreachable";

    return {
      configured: true,
      validConfig: true,
      missingEnvVars: [],
      status,
      bucketReachable: false,
      uploadDownloadAvailable: false,
      latencyMs: Date.now() - started,
      lastVerifiedAt: new Date().toISOString(),
      errorMessage: classified.userMessage,
    };
  }
}

export async function putR2ObjectWithClient({
  client,
  bucketName,
  objectKey,
  body,
  contentType,
  contentLength,
}: {
  client: R2S3ClientLike;
  bucketName: string;
  objectKey: string;
  body: Uint8Array;
  contentType: string;
  contentLength: number;
}): Promise<
  { ok: true } | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  try {
    await client.send(
      new PutObjectCommand({
        Bucket: bucketName,
        Key: objectKey.replace(/^\/+/, ""),
        Body: body,
        ContentType: contentType,
        ContentLength: contentLength,
      }),
      { abortSignal: AbortSignal.timeout(STORAGE_READ_WRITE_TIMEOUT_MS) },
    );
    return { ok: true };
  } catch (err) {
    const classified = classifyR2Error(err);
    return {
      ok: false,
      code: classified.code,
      error: classified.userMessage,
      httpStatus: classified.httpStatus,
    };
  }
}

export async function headR2ObjectWithClient({
  client,
  bucketName,
  objectKey,
}: {
  client: R2S3ClientLike;
  bucketName: string;
  objectKey: string;
}): Promise<
  | { ok: true; contentLength: number; contentType: string | null }
  | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  try {
    const res = (await client.send(
      new HeadObjectCommand({
        Bucket: bucketName,
        Key: objectKey.replace(/^\/+/, ""),
      }),
      { abortSignal: AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS) },
    )) as { ContentLength?: number; ContentType?: string };

    return {
      ok: true,
      contentLength: Number(res?.ContentLength ?? 0),
      contentType: typeof res?.ContentType === "string" ? res.ContentType : null,
    };
  } catch (err) {
    const classified = classifyR2Error(err);
    return {
      ok: false,
      code: classified.code,
      error: classified.userMessage,
      httpStatus: classified.httpStatus,
    };
  }
}

export async function getR2ObjectHeaderBytesWithClient({
  client,
  bucketName,
  objectKey,
  maxBytes = 64,
}: {
  client: R2S3ClientLike;
  bucketName: string;
  objectKey: string;
  maxBytes?: number;
}): Promise<
  | { ok: true; bytes: Uint8Array }
  | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  try {
    const res = (await client.send(
      new GetObjectCommand({
        Bucket: bucketName,
        Key: objectKey.replace(/^\/+/, ""),
        Range: `bytes=0-${Math.max(0, maxBytes - 1)}`,
      }),
      { abortSignal: AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS) },
    )) as { Body?: unknown };

    const bytes = await readBodyBytes(res?.Body);
    return { ok: true, bytes: bytes.subarray(0, maxBytes) };
  } catch (err) {
    const classified = classifyR2Error(err);
    return {
      ok: false,
      code: classified.code,
      error: classified.userMessage,
      httpStatus: classified.httpStatus,
    };
  }
}

export async function getR2ObjectStreamWithClient({
  client,
  bucketName,
  objectKey,
}: {
  client: R2S3ClientLike;
  bucketName: string;
  objectKey: string;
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
    const res = (await client.send(
      new GetObjectCommand({
        Bucket: bucketName,
        Key: objectKey.replace(/^\/+/, ""),
      }),
      { abortSignal: AbortSignal.timeout(STORAGE_READ_WRITE_TIMEOUT_MS) },
    )) as { Body?: unknown; ContentLength?: number; ContentType?: string };

    const body = res?.Body;
    if (!body) {
      return {
        ok: false,
        code: "OBJECT_NOT_FOUND",
        error: "Stored document returned an empty stream.",
        httpStatus: 404,
      };
    }

    if (
      typeof body === "object" &&
      "transformToWebStream" in body &&
      typeof (body as { transformToWebStream?: unknown }).transformToWebStream ===
        "function"
    ) {
      return {
        ok: true,
        stream: (
          body as { transformToWebStream: () => ReadableStream<Uint8Array> }
        ).transformToWebStream(),
        contentLength:
          typeof res.ContentLength === "number" ? res.ContentLength : null,
        contentType:
          typeof res.ContentType === "string" ? res.ContentType : null,
      };
    }

    const bytes = await readBodyBytes(body);
    return {
      ok: true,
      stream: bytes,
      contentLength: bytes.byteLength,
      contentType: typeof res.ContentType === "string" ? res.ContentType : null,
    };
  } catch (err) {
    const classified = classifyR2Error(err);
    return {
      ok: false,
      code: classified.code,
      error: classified.userMessage,
      httpStatus: classified.httpStatus,
    };
  }
}

export async function deleteR2ObjectWithClient({
  client,
  bucketName,
  objectKey,
}: {
  client: R2S3ClientLike;
  bucketName: string;
  objectKey: string;
}): Promise<
  | { ok: true; alreadyAbsent: boolean }
  | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  try {
    await client.send(
      new DeleteObjectCommand({
        Bucket: bucketName,
        Key: objectKey.replace(/^\/+/, ""),
      }),
      { abortSignal: AbortSignal.timeout(STORAGE_DELETE_TIMEOUT_MS) },
    );
    return { ok: true, alreadyAbsent: false };
  } catch (err) {
    const classified = classifyR2Error(err);
    // Deleting an already-absent object is idempotent success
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
