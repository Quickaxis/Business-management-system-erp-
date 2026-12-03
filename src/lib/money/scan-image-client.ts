"use client";

import { MAX_SCAN_IMAGE_BYTES } from "./scan-payment-schema";

const AI_MAX_EDGE_PX = 1600;
const AI_SKIP_RESIZE_BYTES = 450 * 1024;
const AI_JPEG_QUALITY = 0.85;

/**
 * Resizes/compresses large mobile/camera screenshots strictly for faster AI scanning
 * while preserving readable text (1600px max edge).
 * The caller MUST keep the original `File` untouched for private proof attachment.
 */
export async function prepareScreenshotForAiScan(file: File): Promise<File> {
  if (file.size <= 0 || file.size > MAX_SCAN_IMAGE_BYTES) {
    return file;
  }
  if (file.size <= AI_SKIP_RESIZE_BYTES) {
    return file;
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Image decode failed"));
      el.src = objectUrl;
    });

    const srcW = Math.max(1, img.naturalWidth || img.width);
    const srcH = Math.max(1, img.naturalHeight || img.height);
    const scale = Math.min(1, AI_MAX_EDGE_PX / Math.max(srcW, srcH));
    const dstW = Math.max(1, Math.round(srcW * scale));
    const dstH = Math.max(1, Math.round(srcH * scale));

    // If dimensions are already small and file is under 900KB, keep original
    if (scale === 1 && file.size <= 900 * 1024) {
      return file;
    }

    const canvas = document.createElement("canvas");
    canvas.width = dstW;
    canvas.height = dstH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;

    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, dstW, dstH);
    ctx.drawImage(img, 0, 0, dstW, dstH);

    const compressedBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), "image/jpeg", AI_JPEG_QUALITY);
    });

    if (!compressedBlob || compressedBlob.size >= file.size) {
      return file;
    }

    const baseName = file.name.replace(/\.[^.]+$/, "") || "payment-screenshot";
    return new File([compressedBlob], `${baseName}-scan.jpg`, {
      type: "image/jpeg",
    });
  } catch {
    // Safe fallback to original file if browser canvas fails
    return file;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

