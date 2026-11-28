import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { classifyR2Error, resolveDownloadHeaders } from "@/lib/r2/client";
import {
  createStorageSignedDownloadUrl,
  fetchAuthorizedDocumentForRead,
  headStorageObject,
  isProviderAvailable,
} from "@/lib/storage/service";
import { createSupabaseActionClient } from "@/lib/supabase/action";
import { isSupabaseConfigured } from "@/lib/supabase/config";

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store, max-age=0" };

const downloadSchema = z.object({
  documentId: z.string().uuid(),
  disposition: z.enum(["attachment", "inline"]).optional(),
});

export async function POST(request: NextRequest) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: "Document storage is not configured." },
      { status: 503, headers: PRIVATE_NO_STORE },
    );
  }

  const supabase = await createSupabaseActionClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: PRIVATE_NO_STORE },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const parsed = downloadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid document ID." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const docRes = await fetchAuthorizedDocumentForRead(
    supabase,
    user.id,
    parsed.data.documentId,
  );
  if (!docRes.ok) {
    return NextResponse.json(
      { error: docRes.error },
      { status: docRes.status, headers: PRIVATE_NO_STORE },
    );
  }

  if (!isProviderAvailable(docRes.document.storageProvider)) {
    return NextResponse.json(
      {
        error:
          docRes.document.storageProvider === "r2"
            ? "This legacy document uses Cloudflare R2, which is not currently configured on the server."
            : "Supabase Storage is not configured.",
      },
      { status: 503, headers: PRIVATE_NO_STORE },
    );
  }

  const headRes = await headStorageObject(
    supabase,
    docRes.document.storageProvider,
    docRes.document.objectKey,
  );
  if (!headRes.ok) {
    return NextResponse.json(
      { error: headRes.error, code: headRes.code },
      { status: headRes.httpStatus, headers: PRIVATE_NO_STORE },
    );
  }

  const downloadMeta = resolveDownloadHeaders({
    fileName: docRes.document.fileName,
    mimeType: docRes.document.mimeType,
    forceDownload: parsed.data.disposition !== "inline",
  });

  try {
    const signedRes = await createStorageSignedDownloadUrl(supabase, {
      provider: docRes.document.storageProvider,
      objectKey: docRes.document.objectKey,
      expiresSeconds: 60,
      contentType: downloadMeta.contentType,
      contentDisposition: downloadMeta.contentDisposition,
      downloadFileName:
        parsed.data.disposition !== "inline"
          ? downloadMeta.safeFileName
          : undefined,
    });

    if (!signedRes.ok) {
      return NextResponse.json(
        { error: signedRes.error, code: signedRes.code },
        { status: signedRes.httpStatus, headers: PRIVATE_NO_STORE },
      );
    }

    return NextResponse.json(
      {
        downloadUrl: signedRes.signedUrl,
        fileName: downloadMeta.safeFileName,
        contentUrl: `/api/documents/${docRes.document.id}/content?download=1`,
        expiresInSeconds: 60,
      },
      { headers: PRIVATE_NO_STORE },
    );
  } catch (err) {
    const classified = classifyR2Error(err);
    return NextResponse.json(
      { error: classified.userMessage, code: classified.code },
      { status: classified.httpStatus, headers: PRIVATE_NO_STORE },
    );
  }
}
