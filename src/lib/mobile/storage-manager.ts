import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";

const TEMP_DIR = "bizflow-temp";
const PRIVATE_DOCS_DIR = "bizflow-private-docs";

function isNative(): boolean {
  return typeof window !== "undefined" && Capacitor.isNativePlatform();
}

/**
 * Writes a temporary file strictly inside app-private Cache storage (never shared storage).
 */
export async function writeAppPrivateTempFile(params: {
  fileName: string;
  base64Data: string;
}): Promise<string | null> {
  if (!isNative()) return null;
  const safeName = params.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
  const path = `${TEMP_DIR}/${Date.now()}-${safeName}`;
  await Filesystem.writeFile({
    path,
    data: params.base64Data,
    directory: Directory.Cache,
    recursive: true,
  });
  return path;
}

/**
 * Writes a sensitive offline business document strictly inside app-private Data storage.
 */
export async function writeAppPrivateDocument(params: {
  workspaceId: string;
  fileName: string;
  base64Data: string;
}): Promise<string | null> {
  if (!isNative()) return null;
  const safeWs = params.workspaceId.replace(/[^a-zA-Z0-9-]/g, "");
  const safeName = params.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
  const path = `${PRIVATE_DOCS_DIR}/${safeWs}/${Date.now()}-${safeName}`;
  await Filesystem.writeFile({
    path,
    data: params.base64Data,
    directory: Directory.Data,
    recursive: true,
  });
  return path;
}

/**
 * Automatically removes temporary files in app-private Cache older than maxAgeMs (default 24h).
 */
export async function cleanupTempMobileFiles(
  maxAgeMs = 24 * 60 * 60 * 1000,
): Promise<number> {
  if (!isNative()) return 0;
  try {
    const listing = await Filesystem.readdir({
      path: TEMP_DIR,
      directory: Directory.Cache,
    });
    const now = Date.now();
    let removed = 0;
    for (const entry of listing.files) {
      const mtime = Number(entry.mtime ?? 0);
      if (mtime > 0 && now - mtime > maxAgeMs) {
        await Filesystem.deleteFile({
          path: `${TEMP_DIR}/${entry.name}`,
          directory: Directory.Cache,
        }).catch(() => {});
        removed += 1;
      }
    }
    return removed;
  } catch {
    return 0;
  }
}

/**
 * Prompts the user to save a downloaded document using the browser/WebView Storage Access Framework
 * or File System Access API without requesting MANAGE_EXTERNAL_STORAGE.
 */
export async function saveBlobWithUserPrompt(params: {
  blob: Blob;
  fileName: string;
}): Promise<void> {
  const win = window as Window & {
    showSaveFilePicker?: (opts: {
      suggestedName: string;
    }) => Promise<{
      createWritable: () => Promise<{
        write: (data: Blob) => Promise<void>;
        close: () => Promise<void>;
      }>;
    }>;
  };

  if (typeof win.showSaveFilePicker === "function") {
    const handle = await win.showSaveFilePicker({
      suggestedName: params.fileName,
    });
    const writable = await handle.createWritable();
    await writable.write(params.blob);
    await writable.close();
    return;
  }

  const url = URL.createObjectURL(params.blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = params.fileName;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
