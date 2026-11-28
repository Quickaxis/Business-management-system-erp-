"use client";

import {
  R2_DIRECT_SERVER_UPLOAD_MAX_BYTES,
  R2_MAX_FILE_BYTES,
  validateUploadFileMetadata,
} from "@/lib/r2/storage-validation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import type { DocumentCategory } from "@/types/workspace";

export async function uploadDocumentToR2Client({
  workspaceId,
  category,
  title,
  file,
  personId = null,
  transactionId = null,
  projectId = null,
  onProgress,
}: {
  workspaceId: string;
  category: DocumentCategory;
  title: string;
  file: File;
  personId?: string | null;
  transactionId?: string | null;
  projectId?: string | null;
  onProgress?: (label: string) => void;
}): Promise<{ ok: boolean; documentId?: string; fileName?: string; mimeType?: string; error?: string }> {
  const effectiveMime = file.type || "application/octet-stream";
  const preCheck = validateUploadFileMetadata({
    fileName: file.name,
    mimeType: effectiveMime,
    fileSizeBytes: file.size,
  });

  if (!preCheck.ok || !preCheck.normalizedMimeType || !preCheck.sanitizedFileName) {
    return {
      ok: false,
      error: preCheck.error ?? "Unsupported file type or size.",
    };
  }

  if (file.size > R2_MAX_FILE_BYTES) {
    return { ok: false, error: "File exceeds maximum 15 MB limit." };
  }

  try {
    // Files up to 4 MB upload directly through our Next.js server (/api/documents/upload)
    // with full-buffer magic-byte verification and no CORS configuration needed.
    if (file.size <= R2_DIRECT_SERVER_UPLOAD_MAX_BYTES) {
      onProgress?.(`Uploading ${preCheck.sanitizedFileName}...`);
      const formData = new FormData();
      formData.set("file", file);
      formData.set("workspaceId", workspaceId);
      formData.set("category", category);
      formData.set("title", title.trim() || preCheck.sanitizedFileName);
      if (personId) formData.set("personId", personId);
      if (transactionId) formData.set("transactionId", transactionId);
      if (projectId) formData.set("projectId", projectId);

      const uploadRes = await fetch("/api/documents/upload", {
        method: "POST",
        body: formData,
      });

      const uploadData = await uploadRes.json().catch(() => ({}));
      if (!uploadRes.ok || !uploadData.documentId) {
        return {
          ok: false,
          error: uploadData.error ?? "Unable to upload document to private storage.",
        };
      }

      return {
        ok: true,
        documentId: uploadData.documentId,
        fileName: uploadData.fileName ?? preCheck.sanitizedFileName,
        mimeType: uploadData.mimeType ?? preCheck.normalizedMimeType,
      };
    }

    // Larger files (4 MB - 15 MB): signed upload URL -> direct upload -> server verification
    onProgress?.("Preparing secure signed upload...");
    const intentRes = await fetch("/api/documents/upload-url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId,
        category,
        title: title.trim() || preCheck.sanitizedFileName,
        fileName: file.name,
        mimeType: preCheck.normalizedMimeType,
        fileSizeBytes: file.size,
        personId,
        transactionId,
        projectId,
      }),
    });

    const intentData = await intentRes.json().catch(() => ({}));
    if (!intentRes.ok || !intentData.uploadUrl || !intentData.uploadToken) {
      return {
        ok: false,
        error: intentData.error ?? "Unable to prepare document upload.",
      };
    }

    onProgress?.(`Uploading ${preCheck.sanitizedFileName}...`);

    if (intentData.uploadMode === "supabase_signed_upload") {
      if (
        !intentData.bucketId ||
        !intentData.objectPath ||
        !intentData.signedToken
      ) {
        return {
          ok: false,
          error: "Incomplete Supabase signed upload details returned by server.",
        };
      }
      const supabase = createSupabaseBrowserClient();
      const { error: signedUpErr } = await supabase.storage
        .from(intentData.bucketId)
        .uploadToSignedUrl(intentData.objectPath, intentData.signedToken, file, {
          contentType: intentData.mimeType ?? preCheck.normalizedMimeType,
          cacheControl: "0",
        });

      if (signedUpErr) {
        return {
          ok: false,
          error:
            signedUpErr.message ||
            "Private Supabase Storage rejected the signed upload.",
        };
      }
    } else {
      const putRes = await fetch(intentData.uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": intentData.mimeType ?? preCheck.normalizedMimeType,
        },
        body: file,
      });

      if (!putRes.ok) {
        return {
          ok: false,
          error: "Private storage bucket rejected the uploaded file.",
        };
      }
    }

    onProgress?.("Verifying signature & saving metadata...");
    const completeRes = await fetch("/api/documents/complete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        uploadToken: intentData.uploadToken,
      }),
    });

    const completeData = await completeRes.json().catch(() => ({}));
    if (!completeRes.ok || !completeData.documentId) {
      return {
        ok: false,
        error:
          completeData.error ??
          "File uploaded but failed server verification and metadata saving.",
      };
    }

    return {
      ok: true,
      documentId: completeData.documentId,
      fileName: completeData.fileName ?? preCheck.sanitizedFileName,
      mimeType: completeData.mimeType ?? preCheck.normalizedMimeType,
    };
  } catch {
    return { ok: false, error: "Network error while uploading file." };
  }
}

export const uploadDocumentToStorageClient = uploadDocumentToR2Client;
