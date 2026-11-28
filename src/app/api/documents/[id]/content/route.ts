import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { resolveDownloadHeaders } from "@/lib/r2/client";
import {
  fetchAuthorizedDocumentForRead,
  getStorageObjectStream,
  isProviderAvailable,
} from "@/lib/storage/service";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/config";

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store, max-age=0" };
const uuidSchema = z.string().uuid();

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: "Document storage is not configured." },
      { status: 503, headers: PRIVATE_NO_STORE },
    );
  }

  const { id } = await context.params;
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid document ID." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const supabase = await createSupabaseServerClient();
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

  const docRes = await fetchAuthorizedDocumentForRead(
    supabase,
    user.id,
    parsed.data,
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
            ? "Legacy Cloudflare R2 storage credentials are not configured on this server."
            : "Supabase Storage is not configured.",
      },
      { status: 503, headers: PRIVATE_NO_STORE },
    );
  }

  const streamRes = await getStorageObjectStream(
    supabase,
    docRes.document.storageProvider,
    docRes.document.objectKey,
  );
  if (!streamRes.ok) {
    return NextResponse.json(
      { error: streamRes.error, code: streamRes.code },
      { status: streamRes.httpStatus, headers: PRIVATE_NO_STORE },
    );
  }

  const forceDownload = request.nextUrl.searchParams.get("download") === "1";
  const headerInfo = resolveDownloadHeaders({
    fileName: docRes.document.fileName,
    mimeType: docRes.document.mimeType,
    forceDownload,
  });

  const responseBody: BodyInit =
    streamRes.stream instanceof Uint8Array
      ? Buffer.from(streamRes.stream)
      : streamRes.stream;

  return new NextResponse(responseBody, {
    status: 200,
    headers: {
      "Content-Type": headerInfo.contentType,
      "Content-Disposition": headerInfo.contentDisposition,
      ...(streamRes.contentLength !== null
        ? { "Content-Length": String(streamRes.contentLength) }
        : {}),
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
