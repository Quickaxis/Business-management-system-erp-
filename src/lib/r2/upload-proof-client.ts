"use client";

import {
  R2_DIRECT_SERVER_UPLOAD_MAX_BYTES,
  R2_MAX_FILE_BYTES,
  R2_MAX_FILE_MB,
  validateUploadFileMetadata,
} from "@/lib/r2/storage-validation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import type { DocumentCategory } from "@/types/workspace";

async function computeFileSha256Hex(file: File): Promise<string | null> {
  try {
    if (typeof crypto === "undefined" || !crypto.subtle) return null;
    const buffer = await file.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return null;
  }
}

export async function uploadDocumentToR2Client({
  workspaceId,
  category,
  customCategoryId = null,
  sourceDocumentId = null,
  title,
  file,
  personId = null,
  transactionId = null,
  projectId = null,
  propertyId = null,
  leadId = null,
  projectFolderId = null,
  folderId = null,
  collectionId = null,
  docSection = null,
  isPersonalVault = false,
  onProgress,
}: {
  workspaceId: string;
  category: DocumentCategory;
  customCategoryId?: string | null;
  sourceDocumentId?: string | null;
  title: string;
  file: File;
  personId?: string | null;
  transactionId?: string | null;
  projectId?: string | null;
  propertyId?: string | null;
  leadId?: string | null;
  projectFolderId?: string | null;
  folderId?: string | null;
  collectionId?: string | null;
  docSection?: string | null;
  isPersonalVault?: boolean;
  onProgress?: (label: string) => void;
}): Promise<{
  ok: boolean;
  documentId?: string;
  objectKey?: string;
  fileName?: string;
  mimeType?: string;
  duplicateOfExisting?: boolean;
  error?: string;
}> {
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
    return {
      ok: false,
      error: `File exceeds maximum ${R2_MAX_FILE_MB} MB storage limit.`,
    };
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
      if (customCategoryId) formData.set("customCategoryId", customCategoryId);
      if (sourceDocumentId) formData.set("sourceDocumentId", sourceDocumentId);
      formData.set("title", title.trim() || preCheck.sanitizedFileName);
      if (personId) formData.set("personId", personId);
      if (transactionId) formData.set("transactionId", transactionId);
      if (projectId) formData.set("projectId", projectId);
      if (propertyId) formData.set("propertyId", propertyId);
      if (leadId) formData.set("leadId", leadId);
      if (projectFolderId) formData.set("projectFolderId", projectFolderId);
      if (folderId) formData.set("folderId", folderId);
      if (collectionId) formData.set("collectionId", collectionId);
      if (docSection) formData.set("docSection", docSection);
      if (isPersonalVault) formData.set("isPersonalVault", "true");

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
        objectKey: uploadData.objectKey,
        fileName: uploadData.fileName ?? preCheck.sanitizedFileName,
        mimeType: uploadData.mimeType ?? preCheck.normalizedMimeType,
        duplicateOfExisting: Boolean(uploadData.duplicateOfExisting),
      };
    }

    // Larger files (4 MB - 15 MB): signed upload URL -> direct upload -> server verification
    onProgress?.("Preparing secure signed upload...");
    const contentHash = await computeFileSha256Hex(file);
    const intentRes = await fetch("/api/documents/upload-url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId,
        category,
        customCategoryId: customCategoryId || null,
        sourceDocumentId: sourceDocumentId || null,
        contentHash,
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
    if (intentRes.ok && intentData.duplicateOfExisting && intentData.documentId) {
      return {
        ok: true,
        documentId: intentData.documentId,
        objectKey: intentData.objectKey,
        fileName: intentData.fileName ?? preCheck.sanitizedFileName,
        mimeType: intentData.mimeType ?? preCheck.normalizedMimeType,
        duplicateOfExisting: true,
      };
    }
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
      const putOk = await new Promise<boolean>((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", intentData.uploadUrl);
        xhr.setRequestHeader(
          "Content-Type",
          intentData.mimeType ?? preCheck.normalizedMimeType!,
        );
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && ev.total > 0) {
            const pct = Math.min(99, Math.round((ev.loaded / ev.total) * 100));
            onProgress?.(`Uploading ${pct}%...`);
          }
        };
        xhr.onload = () => resolve(xhr.status >= 200 && xhr.status < 300);
        xhr.onerror = () => resolve(false);
        xhr.send(file);
      });

      if (!putOk) {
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
      objectKey: completeData.objectKey,
      fileName: completeData.fileName ?? preCheck.sanitizedFileName,
      mimeType: completeData.mimeType ?? preCheck.normalizedMimeType,
      duplicateOfExisting: Boolean(completeData.duplicateOfExisting),
    };
  } catch {
    return { ok: false, error: "Network error while uploading file." };
  }
}

export const uploadDocumentToStorageClient = uploadDocumentToR2Client;
