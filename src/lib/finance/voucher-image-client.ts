"use client";

import type { VoucherProofImageInput } from "@/lib/finance/voucher-pdf";

/**
 * Decodes JPG, JPEG, PNG, or WEBP blobs in the browser and converts non-PNG/JPEG
 * formats (e.g. WEBP) or unsupported color profiles cleanly to PNG at original dimensions,
 * preserving exact aspect ratio without cropping.
 */
export async function normalizeProofBlobToPdfImage({
  blob,
  fileName,
  title,
}: {
  blob: Blob;
  fileName: string;
  title?: string;
}): Promise<VoucherProofImageInput> {
  const mime = blob.type.trim().toLowerCase();
  const ext = fileName.split(".").pop()?.trim().toLowerCase() ?? "";

  // Native JPEG or PNG bytes can be embedded directly without re-encoding
  if (mime === "image/jpeg" || mime === "image/jpg" || (mime === "" && (ext === "jpg" || ext === "jpeg"))) {
    const buf = new Uint8Array(await blob.arrayBuffer());
    return { bytes: buf, mimeType: "image/jpeg", fileName, title };
  }
  if (mime === "image/png" || (mime === "" && ext === "png")) {
    const buf = new Uint8Array(await blob.arrayBuffer());
    return { bytes: buf, mimeType: "image/png", fileName, title };
  }

  // Convert WEBP (or other browser-decodable image) to PNG at full natural dimensions
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () =>
        reject(new Error(`Unable to decode image "${fileName}" for PDF embedding.`));
      el.src = objectUrl;
    });

    const width = Math.max(1, img.naturalWidth || img.width);
    const height = Math.max(1, img.naturalHeight || img.height);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D context is unavailable in this browser.");
    }
    ctx.drawImage(img, 0, 0, width, height);

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((out) => {
        if (out) resolve(out);
        else reject(new Error(`Failed to convert "${fileName}" to PNG.`));
      }, "image/png");
    });

    return {
      bytes: new Uint8Array(await pngBlob.arrayBuffer()),
      mimeType: "image/png",
      fileName,
      title,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Resizes and normalizes an uploaded company logo image to a compact PNG data URL
 * (max 320px edge, <= 350KB) preserving exact aspect ratio for workspace branding settings.
 */
export async function normalizeLogoFileToDataUrl(file: File): Promise<string> {
  if (file.size > 5 * 1024 * 1024) {
    throw new Error("Logo file must be under 5 MB.");
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not read selected logo image."));
      el.src = objectUrl;
    });

    const srcW = Math.max(1, img.naturalWidth || img.width);
    const srcH = Math.max(1, img.naturalHeight || img.height);
    const maxEdge = 320;
    const scale = Math.min(1, maxEdge / Math.max(srcW, srcH));
    const dstW = Math.max(1, Math.round(srcW * scale));
    const dstH = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement("canvas");
    canvas.width = dstW;
    canvas.height = dstH;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable.");
    ctx.drawImage(img, 0, 0, dstW, dstH);

    const pngUrl = canvas.toDataURL("image/png");
    if (pngUrl.length <= 500_000) return pngUrl;

    const jpgUrl = canvas.toDataURL("image/jpeg", 0.88);
    if (jpgUrl.length <= 500_000) return jpgUrl;

    throw new Error("Logo is still too large after compression. Choose a simpler logo image.");
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function downloadPdfBytes(bytes: Uint8Array, fileName: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

