export const R2_MAX_FILE_BYTES = 50 * 1024 * 1024; // 50 MB (Supabase Storage standard bucket limit)
export const R2_MAX_FILE_MB = 50;

/**
 * Files up to 4 MB are uploaded directly through the Next.js server (/api/documents/upload)
 * so uploads work with zero CORS requirements and full-buffer magic-byte inspection.
 * Larger files (4 MB – 50 MB) stay within serverless payload limits by using
 * direct-to-storage signed upload URLs + /api/documents/complete server verification.
 */
export const R2_DIRECT_SERVER_UPLOAD_MAX_BYTES = 4 * 1024 * 1024; // 4 MB

export const R2_ALLOWED_DOCUMENT_CATEGORIES = new Set([
  "bills",
  "invoices",
  "payment_proofs",
  "contracts",
  "agreements",
  "receipts",
  "property_documents",
  "gst_documents",
  "project_photos",
  "audio_notes",
  "other",
]);

export const R2_ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "audio/mpeg",
  "audio/mp4",
  "audio/webm",
  "audio/ogg",
  "audio/wav",
  "text/csv",
]);

export const R2_SAFE_INLINE_MIME_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export const R2_ALLOWED_EXTENSIONS = new Set([
  "pdf",
  "jpg",
  "jpeg",
  "png",
  "webp",
  "heic",
  "mp3",
  "m4a",
  "webm",
  "ogg",
  "wav",
  "csv",
]);

const EXTENSION_MIME_MAP: Record<string, readonly string[]> = {
  pdf: ["application/pdf"],
  jpg: ["image/jpeg"],
  jpeg: ["image/jpeg"],
  png: ["image/png"],
  webp: ["image/webp"],
  heic: ["image/heic"],
  mp3: ["audio/mpeg"],
  m4a: ["audio/mp4"],
  webm: ["audio/webm"],
  ogg: ["audio/ogg"],
  wav: ["audio/wav"],
  csv: ["text/csv"],
};

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  endpoint: string;
}

export interface R2EnvValidationResult {
  configured: boolean;
  valid: boolean;
  missingEnvVars: string[];
  config: R2Config | null;
  configError: string | null;
}

export type R2HealthState =
  | "not_configured"
  | "invalid_config"
  | "connected"
  | "auth_error"
  | "bucket_missing"
  | "unreachable";

export interface R2StorageHealthStatus {
  configured: boolean;
  validConfig: boolean;
  missingEnvVars: string[];
  status: R2HealthState;
  bucketReachable: boolean;
  uploadDownloadAvailable: boolean;
  latencyMs: number | null;
  lastVerifiedAt: string | null;
  errorMessage: string | null;
}

export type R2ErrorCode =
  | "NOT_CONFIGURED"
  | "INVALID_CONFIG"
  | "AUTH_ERROR"
  | "BUCKET_MISSING"
  | "OBJECT_NOT_FOUND"
  | "TIMEOUT"
  | "NETWORK_ERROR"
  | "STORAGE_ERROR";

export const R2_REQUIRED_ENV_VARS = [
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET_NAME",
  "R2_ENDPOINT",
] as const;

export function getMissingR2EnvVarsFromSource(
  env: Record<string, string | undefined>,
): string[] {
  return R2_REQUIRED_ENV_VARS.filter((name) => !env[name]?.trim());
}

export function validateR2EnvironmentConfig(
  env: Record<string, string | undefined>,
): R2EnvValidationResult {
  const missingEnvVars = getMissingR2EnvVarsFromSource(env);
  if (missingEnvVars.length > 0) {
    return {
      configured: false,
      valid: false,
      missingEnvVars,
      config: null,
      configError: `Missing R2 environment variables: ${missingEnvVars.join(", ")}.`,
    };
  }

  const accountId = env.R2_ACCOUNT_ID!.trim();
  const accessKeyId = env.R2_ACCESS_KEY_ID!.trim();
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY!.trim();
  const bucketName = env.R2_BUCKET_NAME!.trim();
  const rawEndpoint = env.R2_ENDPOINT!.trim().replace(/\/+$/, "");

  if (!/^[a-f0-9]{16,64}$/i.test(accountId)) {
    return {
      configured: true,
      valid: false,
      missingEnvVars: [],
      config: null,
      configError: "R2_ACCOUNT_ID format appears invalid.",
    };
  }

  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucketName) || bucketName.includes("..")) {
    return {
      configured: true,
      valid: false,
      missingEnvVars: [],
      config: null,
      configError: "R2_BUCKET_NAME must be a valid lowercase S3-compatible bucket name.",
    };
  }

  let endpointUrl: URL;
  try {
    endpointUrl = new URL(rawEndpoint);
  } catch {
    return {
      configured: true,
      valid: false,
      missingEnvVars: [],
      config: null,
      configError: "R2_ENDPOINT must be a valid HTTPS URL (e.g. https://<ACCOUNT_ID>.r2.cloudflarestorage.com).",
    };
  }

  if (endpointUrl.protocol !== "https:" || endpointUrl.username || endpointUrl.password) {
    return {
      configured: true,
      valid: false,
      missingEnvVars: [],
      config: null,
      configError: "R2_ENDPOINT must use HTTPS without embedded credentials.",
    };
  }

  if (endpointUrl.pathname && endpointUrl.pathname !== "/") {
    return {
      configured: true,
      valid: false,
      missingEnvVars: [],
      config: null,
      configError:
        "R2_ENDPOINT must be the root S3 endpoint (without a bucket path suffix).",
    };
  }

  if (!endpointUrl.hostname.toLowerCase().endsWith(".r2.cloudflarestorage.com")) {
    return {
      configured: true,
      valid: false,
      missingEnvVars: [],
      config: null,
      configError:
        "R2_ENDPOINT host must point to Cloudflare R2 (*.r2.cloudflarestorage.com).",
    };
  }

  return {
    configured: true,
    valid: true,
    missingEnvVars: [],
    config: {
      accountId,
      accessKeyId,
      secretAccessKey,
      bucketName,
      endpoint: endpointUrl.origin,
    },
    configError: null,
  };
}

export function normalizeR2MimeType(
  rawMimeType: string | null | undefined,
  fileName?: string | null,
): string {
  const cleaned = (rawMimeType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (cleaned === "image/jpg" || cleaned === "image/pjpeg") return "image/jpeg";
  if (cleaned === "audio/x-wav" || cleaned === "audio/wave") return "audio/wav";
  if (cleaned === "audio/x-m4a" || cleaned === "audio/aac") return "audio/mp4";
  if (cleaned === "audio/mp3") return "audio/mpeg";
  if (cleaned === "application/csv" || cleaned === "application/vnd.ms-excel") {
    const ext = (fileName ?? "").split(".").pop()?.trim().toLowerCase() ?? "";
    if (ext === "csv") return "text/csv";
  }

  if (
    (!cleaned || cleaned === "application/octet-stream") &&
    fileName
  ) {
    const ext = fileName.split(".").pop()?.trim().toLowerCase() ?? "";
    const inferred = EXTENSION_MIME_MAP[ext]?.[0];
    if (inferred) return inferred;
  }

  return cleaned;
}

export function sanitizeStorageFileName(fileName: string): string {
  // Strip any Unix/Windows directory components first
  const base = fileName.split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .replace(/\u0000/g, "")
    .replace(/\.\.+/g, ".")
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/^[._-]+/, "")
    .slice(0, 80);

  return cleaned || "document.bin";
}

export function buildWorkspaceObjectKey({
  workspaceId,
  category,
  fileName,
  objectUuid,
}: {
  workspaceId: string;
  category: string;
  fileName: string;
  objectUuid: string;
}): string {
  if (!UUID_REGEX.test(workspaceId)) {
    throw new Error("Invalid workspace ID for object key generation.");
  }
  if (!UUID_REGEX.test(objectUuid)) {
    throw new Error("Invalid unique object ID for object key generation.");
  }
  if (!R2_ALLOWED_DOCUMENT_CATEGORIES.has(category)) {
    throw new Error("Unsupported document category for storage key.");
  }

  const safeName = sanitizeStorageFileName(fileName);
  return `workspaces/${workspaceId}/${category}/${objectUuid}-${safeName}`;
}

export function isValidWorkspaceObjectKey(
  objectKey: string,
  workspaceId: string,
): boolean {
  if (!objectKey || !UUID_REGEX.test(workspaceId)) return false;
  if (
    objectKey.length < 16 ||
    objectKey.length > 500 ||
    objectKey.startsWith("/") ||
    objectKey.includes("\\") ||
    objectKey.includes("..") ||
    objectKey.includes("//") ||
    /[\u0000-\u001f\u007f]/.test(objectKey)
  ) {
    return false;
  }

  const expectedPrefix = `workspaces/${workspaceId}/`;
  if (!objectKey.startsWith(expectedPrefix)) return false;

  const rest = objectKey.slice(expectedPrefix.length);
  const slashIdx = rest.indexOf("/");
  if (slashIdx <= 0) return false;

  const category = rest.slice(0, slashIdx);
  const tail = rest.slice(slashIdx + 1);

  if (!R2_ALLOWED_DOCUMENT_CATEGORIES.has(category)) return false;
  if (!tail || tail.includes("/") || tail.length < 10) return false;

  // Reject un-prefixed or spoofed filenames when canonical format applies,
  // while permitting UUID-<name> canonical keys.
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-[a-zA-Z0-9._-]+$/i.test(
    tail,
  );
}

export function validateUploadFileMetadata({
  fileName,
  mimeType,
  fileSizeBytes,
}: {
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
}): {
  ok: boolean;
  normalizedMimeType?: string;
  extension?: string;
  sanitizedFileName?: string;
  error?: string;
} {
  const trimmedName = fileName.trim();
  if (!trimmedName || trimmedName.includes("\u0000")) {
    return { ok: false, error: "A valid file name is required." };
  }

  if (
    trimmedName.includes("..") ||
    /[\\/]/.test(trimmedName)
  ) {
    return {
      ok: false,
      error: "File name must not contain directory paths or traversal segments.",
    };
  }

  if (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0) {
    return { ok: false, error: "Empty files cannot be uploaded." };
  }

  if (fileSizeBytes > R2_MAX_FILE_BYTES) {
    return { ok: false, error: `File exceeds maximum ${R2_MAX_FILE_MB} MB limit.` };
  }

  const ext = trimmedName.split(".").pop()?.trim().toLowerCase() ?? "";
  if (!ext || !R2_ALLOWED_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      error: `File extension ".${ext || "unknown"}" is not permitted.`,
    };
  }

  const normalizedMime = normalizeR2MimeType(mimeType, trimmedName);
  if (!R2_ALLOWED_MIME_TYPES.has(normalizedMime)) {
    return {
      ok: false,
      error: `MIME type "${normalizedMime || "unknown"}" is not permitted.`,
    };
  }

  const allowedForExt = EXTENSION_MIME_MAP[ext] ?? [];
  if (!allowedForExt.includes(normalizedMime)) {
    return {
      ok: false,
      error: `File extension ".${ext}" does not match content type "${normalizedMime}".`,
    };
  }

  return {
    ok: true,
    normalizedMimeType: normalizedMime,
    extension: ext,
    sanitizedFileName: sanitizeStorageFileName(trimmedName),
  };
}

function matchesAscii(bytes: Uint8Array, offset: number, ascii: string): boolean {
  if (bytes.length < offset + ascii.length) return false;
  for (let i = 0; i < ascii.length; i += 1) {
    if (bytes[offset + i] !== ascii.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Inspects file header magic bytes against the validated MIME type to detect
 * spoofed executables, HTML payloads, or corrupted uploads.
 */
export function inspectFileSignature(
  bytes: Uint8Array,
  normalizedMimeType: string,
): { ok: boolean; error?: string } {
  if (!bytes || bytes.length === 0) {
    return { ok: false, error: "Uploaded file contains no bytes." };
  }

  switch (normalizedMimeType) {
    case "application/pdf": {
      if (!matchesAscii(bytes, 0, "%PDF-")) {
        return { ok: false, error: "File content is not a valid PDF document." };
      }
      return { ok: true };
    }
    case "image/jpeg": {
      if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
        return { ok: false, error: "File content does not match JPEG signature." };
      }
      return { ok: true };
    }
    case "image/png": {
      const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
      if (bytes.length < sig.length || sig.some((b, idx) => bytes[idx] !== b)) {
        return { ok: false, error: "File content does not match PNG signature." };
      }
      return { ok: true };
    }
    case "image/webp": {
      if (!matchesAscii(bytes, 0, "RIFF") || !matchesAscii(bytes, 8, "WEBP")) {
        return { ok: false, error: "File content does not match WEBP signature." };
      }
      return { ok: true };
    }
    case "image/heic": {
      const hasFtyp = matchesAscii(bytes, 4, "ftyp");
      const brandMatches =
        matchesAscii(bytes, 8, "heic") ||
        matchesAscii(bytes, 8, "heix") ||
        matchesAscii(bytes, 8, "hevc") ||
        matchesAscii(bytes, 8, "hevx") ||
        matchesAscii(bytes, 8, "mif1") ||
        matchesAscii(bytes, 8, "msf1");
      if (!hasFtyp || !brandMatches) {
        return { ok: false, error: "File content does not match HEIC image container." };
      }
      return { ok: true };
    }
    case "audio/wav": {
      if (!matchesAscii(bytes, 0, "RIFF") || !matchesAscii(bytes, 8, "WAVE")) {
        return { ok: false, error: "File content does not match WAV audio signature." };
      }
      return { ok: true };
    }
    case "audio/ogg": {
      if (!matchesAscii(bytes, 0, "OggS")) {
        return { ok: false, error: "File content does not match OGG audio signature." };
      }
      return { ok: true };
    }
    case "audio/webm": {
      if (
        bytes.length < 4 ||
        bytes[0] !== 0x1a ||
        bytes[1] !== 0x45 ||
        bytes[2] !== 0xdf ||
        bytes[3] !== 0xa3
      ) {
        return { ok: false, error: "File content does not match WebM signature." };
      }
      return { ok: true };
    }
    case "audio/mp4": {
      if (!matchesAscii(bytes, 4, "ftyp")) {
        return { ok: false, error: "File content does not match M4A/MP4 audio container." };
      }
      return { ok: true };
    }
    case "audio/mpeg": {
      const hasId3 = matchesAscii(bytes, 0, "ID3");
      const hasFrameSync =
        bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
      if (!hasId3 && !hasFrameSync) {
        return { ok: false, error: "File content does not match MP3 audio signature." };
      }
      return { ok: true };
    }
    case "text/csv": {
      // Reject obvious binary/executable signatures and NUL bytes
      if (
        matchesAscii(bytes, 0, "MZ") ||
        matchesAscii(bytes, 0, "%PDF-") ||
        matchesAscii(bytes, 0, "PK\x03\x04") ||
        (bytes[0] === 0x7f && matchesAscii(bytes, 1, "ELF"))
      ) {
        return { ok: false, error: "CSV upload rejected: binary or archive content detected." };
      }
      const sample = bytes.subarray(0, Math.min(bytes.length, 512));
      for (const byte of sample) {
        if (byte === 0) {
          return { ok: false, error: "CSV upload rejected: binary NUL byte detected." };
        }
      }
      return { ok: true };
    }
    default:
      return { ok: false, error: "Unsupported MIME type for signature inspection." };
  }
}

export function resolveDownloadHeaders({
  fileName,
  mimeType,
  forceDownload = false,
}: {
  fileName: string;
  mimeType: string | null | undefined;
  forceDownload?: boolean;
}): {
  contentType: string;
  contentDisposition: string;
  safeFileName: string;
} {
  const safeFileName = sanitizeStorageFileName(fileName);
  const normalizedMime = normalizeR2MimeType(mimeType, safeFileName);
  const safeContentType = R2_ALLOWED_MIME_TYPES.has(normalizedMime)
    ? normalizedMime
    : "application/octet-stream";

  const canRenderInline =
    !forceDownload && R2_SAFE_INLINE_MIME_TYPES.has(safeContentType);

  return {
    contentType: safeContentType,
    contentDisposition: `${canRenderInline ? "inline" : "attachment"}; filename="${safeFileName}"`,
    safeFileName,
  };
}

export function sanitizeR2ErrorMessage(rawMessage: string): string {
  // Never expose access keys, signatures, signed query params, or full internal URLs
  return rawMessage
    .replace(/X-Amz-[^&\s]+/gi, "[REDACTED]")
    .replace(/https?:\/\/[^\s]+/gi, "[R2_ENDPOINT]")
    .replace(/AKIA[0-9A-Z]{16}/g, "[REDACTED_KEY]")
    .slice(0, 220);
}

export function classifyR2Error(error: unknown): {
  code: R2ErrorCode;
  userMessage: string;
  httpStatus: number;
} {
  const name =
    error && typeof error === "object" && "name" in error
      ? String((error as { name?: unknown }).name ?? "")
      : "";
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Unexpected Cloudflare R2 storage error.";
  const metaStatus =
    error &&
    typeof error === "object" &&
    "$metadata" in error &&
    typeof (error as { $metadata?: { httpStatusCode?: unknown } }).$metadata === "object"
      ? Number(
          (error as { $metadata?: { httpStatusCode?: unknown } }).$metadata
            ?.httpStatusCode ?? 0,
        )
      : 0;

  if (
    name === "NoSuchKey" ||
    name === "NotFound" ||
    metaStatus === 404 && !/NoSuchBucket/i.test(name + message)
  ) {
    if (/NoSuchBucket/i.test(name + message)) {
      return {
        code: "BUCKET_MISSING",
        userMessage: "Configured Cloudflare R2 bucket was not found.",
        httpStatus: 503,
      };
    }
    return {
      code: "OBJECT_NOT_FOUND",
      userMessage: "Stored file object could not be found in private storage.",
      httpStatus: 404,
    };
  }

  if (name === "NoSuchBucket" || /NoSuchBucket/i.test(message)) {
    return {
      code: "BUCKET_MISSING",
      userMessage: "Configured Cloudflare R2 bucket does not exist or is inaccessible.",
      httpStatus: 503,
    };
  }

  if (
    name === "InvalidAccessKeyId" ||
    name === "SignatureDoesNotMatch" ||
    name === "AccessDenied" ||
    name === "CredentialsProviderError" ||
    metaStatus === 401 ||
    metaStatus === 403
  ) {
    return {
      code: "AUTH_ERROR",
      userMessage: "Cloudflare R2 authentication failed. Verify server R2 API credentials.",
      httpStatus: 503,
    };
  }

  if (
    name === "AbortError" ||
    name === "TimeoutError" ||
    /timed?\s*out/i.test(message)
  ) {
    return {
      code: "TIMEOUT",
      userMessage: "Cloudflare R2 storage request timed out. Please retry cleanly.",
      httpStatus: 504,
    };
  }

  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|network/i.test(message)) {
    return {
      code: "NETWORK_ERROR",
      userMessage: "Cloudflare R2 storage endpoint is temporarily unreachable.",
      httpStatus: 503,
    };
  }

  return {
    code: "STORAGE_ERROR",
    userMessage: `Storage error: ${sanitizeR2ErrorMessage(message)}`,
    httpStatus: 502,
  };
}

