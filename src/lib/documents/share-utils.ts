import { Capacitor, registerPlugin } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";

export interface ShareFileResult {
  ok: boolean;
  method: "native-share" | "cancelled" | "unsupported";
  error?: string;
}

interface NativeSharePlugin {
  shareCacheFile(options: {
    path: string;
    mimeType: string;
    title: string;
    text?: string;
  }): Promise<{ shared: boolean }>;
}

const NativePermissionsShare =
  typeof window !== "undefined"
    ? registerPlugin<NativeSharePlugin>("NativePermissions")
    : null;

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function shareViaCapacitorAndroid({
  file,
  title,
  text,
}: {
  file: File;
  title: string;
  text?: string;
}): Promise<ShareFileResult | null> {
  if (
    typeof window === "undefined" ||
    !Capacitor.isNativePlatform() ||
    Capacitor.getPlatform() !== "android" ||
    !NativePermissionsShare
  ) {
    return null;
  }

  try {
    const safeName = (file.name || "receipt.pdf").replace(/[^a-zA-Z0-9._-]/g, "_");
    const cachePath = `shared/${Date.now()}-${safeName}`;
    const base64Data = await fileToBase64(file);
    await Filesystem.writeFile({
      path: cachePath,
      data: base64Data,
      directory: Directory.Cache,
      recursive: true,
    });
    await NativePermissionsShare.shareCacheFile({
      path: cachePath,
      mimeType: file.type || "application/pdf",
      title,
      text: text ?? title,
    });
    return { ok: true, method: "native-share" };
  } catch (err) {
    return {
      ok: false,
      method: "unsupported",
      error:
        err instanceof Error
          ? err.message
          : "Android native share sheet could not be opened.",
    };
  }
}

export function canShareFileViaWebShare(file: File): boolean {
  if (typeof navigator === "undefined" || typeof navigator.share !== "function") {
    return false;
  }
  if (typeof navigator.canShare !== "function") {
    return false;
  }
  try {
    return navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

export async function shareFileWithSystemSheet({
  file,
  title,
  text,
}: {
  file: File;
  title: string;
  text?: string;
}): Promise<ShareFileResult> {
  const androidResult = await shareViaCapacitorAndroid({ file, title, text });
  if (androidResult) {
    return androidResult;
  }

  if (!canShareFileViaWebShare(file)) {
    return { ok: false, method: "unsupported" };
  }

  try {
    await navigator.share({
      files: [file],
      title,
      text: text ?? title,
    });
    return { ok: true, method: "native-share" };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return { ok: true, method: "cancelled" };
    }
    return {
      ok: false,
      method: "unsupported",
      error: err instanceof Error ? err.message : "File sharing was blocked.",
    };
  }
}

export function triggerBrowserFileDownload(
  blobOrFile: Blob,
  fileName: string,
): void {
  const url = URL.createObjectURL(blobOrFile);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function buildWhatsAppTextShareUrl(message: string): string {
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}

