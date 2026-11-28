import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createR2PresignedUrl, isR2Configured } from "@/lib/r2/client";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/config";

const uuidSchema = z.string().uuid();

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  if (!isSupabaseConfigured() || !isR2Configured()) {
    return NextResponse.json(
      { error: "Document storage is not configured." },
      { status: 503 },
    );
  }

  const { id } = await context.params;
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid document ID." }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // RLS guarantees only authorized workspace members can read this document metadata
  let { data: doc, error } = await supabase
    .from("document_metadata")
    .select("id, workspace_id, r2_object_key, mime_type, file_name")
    .eq("id", parsed.data)
    .is("deleted_at", null)
    .maybeSingle();

  if (
    error &&
    (error.code === "42703" ||
      error.code === "PGRST204" ||
      /could not find the .+ column/i.test(error.message ?? ""))
  ) {
    ({ data: doc, error } = await supabase
      .from("document_metadata")
      .select("id, workspace_id, r2_object_key, mime_type, file_name")
      .eq("id", parsed.data)
      .maybeSingle());
  }

  if (error || !doc) {
    return NextResponse.json({ error: "Document not found." }, { status: 404 });
  }

  if (
    !doc.r2_object_key.startsWith(`workspaces/${doc.workspace_id}/`) ||
    doc.r2_object_key.includes("..")
  ) {
    return NextResponse.json(
      { error: "Invalid document storage key." },
      { status: 403 },
    );
  }

  const signedGetUrl = createR2PresignedUrl({
    method: "GET",
    objectKey: doc.r2_object_key,
    expiresSeconds: 60,
  });

  const upstream = await fetch(signedGetUrl, { cache: "no-store" });
  if (!upstream.ok || !upstream.body) {
    return NextResponse.json(
      { error: "Unable to retrieve stored document bytes." },
      { status: 502 },
    );
  }

  const safeFileName = doc.file_name.replace(/[^a-zA-Z0-9._-]/g, "_");
  return new NextResponse(upstream.body, {
    status: 200,
    headers: {
      "Content-Type": doc.mime_type || "application/octet-stream",
      "Content-Disposition": `inline; filename="${safeFileName}"`,
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

