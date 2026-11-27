"use client";

import { saveDocumentMetadataAction } from "@/lib/actions/business-actions";
import type { DocumentCategory } from "@/types/workspace";

export async function uploadDocumentToR2Client({
  workspaceId,
  category,
  title,
  file,
  personId = null,
  transactionId = null,
  projectId = null,
}: {
  workspaceId: string;
  category: DocumentCategory;
  title: string;
  file: File;
  personId?: string | null;
  transactionId?: string | null;
  projectId?: string | null;
}): Promise<{ ok: boolean; documentId?: string; error?: string }> {
  try {
    const intentRes = await fetch("/api/documents/upload-url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId,
        category,
        title: title.trim() || file.name,
        fileName: file.name,
        mimeType: file.type || "application/octet-stream",
        fileSizeBytes: file.size,
        personId,
        transactionId,
        projectId,
      }),
    });

    const intentData = await intentRes.json();
    if (!intentRes.ok || !intentData.uploadUrl || !intentData.objectKey) {
      return {
        ok: false,
        error: intentData.error ?? "Unable to prepare document upload.",
      };
    }

    const putRes = await fetch(intentData.uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": file.type || "application/octet-stream",
      },
      body: file,
    });

    if (!putRes.ok) {
      return {
        ok: false,
        error: "Storage bucket rejected the uploaded file.",
      };
    }

    const metaRes = await saveDocumentMetadataAction({
      workspaceId,
      category,
      title: title.trim() || file.name,
      fileName: file.name,
      mimeType: file.type || "application/octet-stream",
      fileSizeBytes: file.size,
      r2ObjectKey: intentData.objectKey,
      personId,
      transactionId,
      projectId,
    });

    if (metaRes.status === "error") {
      return {
        ok: false,
        error: metaRes.message ?? "File uploaded but failed to save metadata.",
      };
    }

    return { ok: true, documentId: metaRes.data?.id };
  } catch {
    return { ok: false, error: "Network error while uploading proof file." };
  }
}

