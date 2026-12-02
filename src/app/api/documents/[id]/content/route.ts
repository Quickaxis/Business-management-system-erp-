import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { resolveDownloadHeaders } from "@/lib/r2/client";
import {
  createStorageSignedDownloadUrl,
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

  const forceDownload = request.nextUrl.searchParams.get("download") === "1";
  const headerInfo = resolveDownloadHeaders({
    fileName: docRes.document.fileName,
    mimeType: docRes.document.mimeType,
    forceDownload,
  });

  // Support HTTP Range requests (206 Partial Content) for incremental PDF.js streaming
  const rangeHeader = request.headers.get("range");
  if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader.trim())) {
    const signedRes = await createStorageSignedDownloadUrl(supabase, {
      provider: docRes.document.storageProvider,
      objectKey: docRes.document.objectKey,
      contentType: headerInfo.contentType,
      contentDisposition: headerInfo.contentDisposition,
      downloadFileName: docRes.document.fileName,
      expiresSeconds: 60,
    });

    if (signedRes.ok) {
      const upstream = await fetch(signedRes.signedUrl, {
        headers: { Range: rangeHeader.trim() },
        cache: "no-store",
      });
      if (upstream.status === 206 || upstream.status === 200) {
        const resHeaders = new Headers({
          "Content-Type": headerInfo.contentType,
          "Content-Disposition": headerInfo.contentDisposition,
          "Accept-Ranges": "bytes",
          "Cache-Control": "private, no-store, max-age=0",
          "X-Content-Type-Options": "nosniff",
        });
        const contentRange = upstream.headers.get("content-range");
        const contentLength = upstream.headers.get("content-length");
        if (contentRange) resHeaders.set("Content-Range", contentRange);
        if (contentLength) resHeaders.set("Content-Length", contentLength);

        return new NextResponse(upstream.body, {
          status: upstream.status,
          headers: resHeaders,
        });
      }
    }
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

  const responseBody: BodyInit =
    streamRes.stream instanceof Uint8Array
      ? Buffer.from(streamRes.stream)
      : streamRes.stream;

  return new NextResponse(responseBody, {
    status: 200,
    headers: {
      "Content-Type": headerInfo.contentType,
      "Content-Disposition": headerInfo.contentDisposition,
      "Accept-Ranges": "bytes",
      ...(streamRes.contentLength !== null
        ? { "Content-Length": String(streamRes.contentLength) }
        : {}),
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
