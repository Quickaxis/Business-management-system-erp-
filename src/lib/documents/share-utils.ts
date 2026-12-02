export interface ShareFileResult {
  ok: boolean;
  method: "native-share" | "cancelled" | "unsupported";
  error?: string;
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

