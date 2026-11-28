import { R2_MAX_FILE_BYTES } from "./storage-validation.ts";

export const VOUCHER_PROOF_MAX_BYTES = R2_MAX_FILE_BYTES; // 15 MB

export const VOUCHER_PROOF_IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
]);

export const VOUCHER_PROOF_IMAGE_EXTENSIONS = new Set([
  "jpg",
  "jpeg",
  "png",
  "webp",
]);

export interface ProofFileValidationResult {
  ok: boolean;
  normalizedMimeType?: "image/jpeg" | "image/png" | "image/webp";
  error?: string;
}

export function isProofImageMimeOrFileName(
  mimeType: string | null | undefined,
  fileName: string | null | undefined,
): boolean {
  const mime = (mimeType ?? "").trim().toLowerCase();
  if (VOUCHER_PROOF_IMAGE_MIME_TYPES.has(mime)) return true;
  const ext = (fileName ?? "").split(".").pop()?.trim().toLowerCase() ?? "";
  return VOUCHER_PROOF_IMAGE_EXTENSIONS.has(ext);
}

export function validateVoucherProofImageFile(file: {
  name: string;
  type: string;
  size: number;
}): ProofFileValidationResult {
  if (!file.name.trim()) {
    return { ok: false, error: "File name is missing." };
  }
  if (file.size <= 0) {
    return { ok: false, error: `"${file.name}" is empty.` };
  }
  if (file.size > VOUCHER_PROOF_MAX_BYTES) {
    return {
      ok: false,
      error: `"${file.name}" exceeds the 15 MB maximum limit.`,
    };
  }

  const ext = file.name.split(".").pop()?.trim().toLowerCase() ?? "";
  const mime = file.type.trim().toLowerCase();

  if (
    !VOUCHER_PROOF_IMAGE_EXTENSIONS.has(ext) ||
    (mime && !VOUCHER_PROOF_IMAGE_MIME_TYPES.has(mime))
  ) {
    return {
      ok: false,
      error: `"${file.name}" is not a supported image format. Use JPG, JPEG, PNG, or WEBP.`,
    };
  }

  const normalizedMimeType: "image/jpeg" | "image/png" | "image/webp" =
    mime === "image/png" || ext === "png"
      ? "image/png"
      : mime === "image/webp" || ext === "webp"
        ? "image/webp"
        : "image/jpeg";

  return { ok: true, normalizedMimeType };
}

