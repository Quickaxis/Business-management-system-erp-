import {
  R2_MAX_FILE_BYTES,
  R2_MAX_FILE_MB,
  validateUploadFileMetadata,
} from "../r2/storage-validation.ts";

export type BulkQueueItemStatus =
  | "queued"
  | "invalid"
  | "uploading"
  | "uploaded"
  | "duplicate"
  | "failed";

export interface BulkUploadQueueItem {
  localId: string;
  file: File;
  title: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  status: BulkQueueItemStatus;
  progressLabel?: string;
  error?: string;
  documentId?: string;
  objectKey?: string;
  previewUrl?: string;
}

const UUID_STEM_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_HASH_STEM_RE = /^[0-9a-f]{24,}$/i;
const STORAGE_KEY_STEM_RE = /^(pending-|r2-|storage-|obj-)[0-9a-f-]{8,}$/i;

/**
 * Derives a clean default document title from a filename by stripping the
 * trailing extension while preserving the original filename in metadata.
 * Returns "" for opaque UUIDs, hex hashes, or internal storage keys so the
 * user is prompted to enter a meaningful title.
 */
export function deriveDefaultTitleFromFileName(fileName: string): string {
  const trimmed = fileName.trim();
  if (!trimmed) return "";
  const withoutExt = trimmed.replace(/\.[^/.]+$/, "").trim();
  if (!withoutExt) return "";
  if (
    UUID_STEM_RE.test(withoutExt) ||
    HEX_HASH_STEM_RE.test(withoutExt) ||
    STORAGE_KEY_STEM_RE.test(withoutExt)
  ) {
    return "";
  }
  return withoutExt;
}

/**
 * Validates a single file against the per-file storage limit and supported
 * MIME/extension rules. Never applies a combined batch size limit.
 */
export function validateBulkQueueFile(file: {
  name: string;
  type: string;
  size: number;
}): { ok: true; mimeType: string; sanitizedFileName: string } | { ok: false; error: string } {
  if (file.size <= 0) {
    return { ok: false, error: "File is empty (0 bytes)." };
  }
  if (file.size > R2_MAX_FILE_BYTES) {
    return {
      ok: false,
      error: `Exceeds the ${R2_MAX_FILE_MB} MB per-file maximum.`,
    };
  }
  const check = validateUploadFileMetadata({
    fileName: file.name,
    mimeType: file.type || "application/octet-stream",
    fileSizeBytes: file.size,
  });
  if (!check.ok || !check.normalizedMimeType || !check.sanitizedFileName) {
    return {
      ok: false,
      error: check.error ?? "Unsupported file type or filename.",
    };
  }
  return {
    ok: true,
    mimeType: check.normalizedMimeType,
    sanitizedFileName: check.sanitizedFileName,
  };
}

/**
 * Executes async tasks over an array with a fixed concurrency cap (default 3)
 * so bulk uploads do not overwhelm browser connections or storage.
 */
export async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let cursor = 0;

  async function runWorker() {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      await worker(items[idx]!, idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
}

export function summarizeBulkQueue(items: readonly BulkUploadQueueItem[]) {
  let totalBytes = 0;
  let validCount = 0;
  let invalidCount = 0;
  let uploadedCount = 0;
  let duplicateCount = 0;
  let failedCount = 0;
  let uploadingCount = 0;
  let queuedCount = 0;

  for (const item of items) {
    totalBytes += item.fileSizeBytes;
    if (item.status === "invalid") {
      invalidCount += 1;
    } else {
      validCount += 1;
    }
    if (item.status === "uploaded") uploadedCount += 1;
    else if (item.status === "duplicate") duplicateCount += 1;
    else if (item.status === "failed") failedCount += 1;
    else if (item.status === "uploading") uploadingCount += 1;
    else if (item.status === "queued") queuedCount += 1;
  }

  const completedCount = uploadedCount + duplicateCount;
  return {
    totalCount: items.length,
    totalBytes,
    validCount,
    invalidCount,
    uploadedCount,
    duplicateCount,
    failedCount,
    uploadingCount,
    queuedCount,
    completedCount,
    pendingRetryCount: queuedCount + failedCount,
  };
}

