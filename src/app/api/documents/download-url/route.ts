import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createR2PresignedUrl, isR2Configured } from "@/lib/r2/client";
import { createSupabaseActionClient } from "@/lib/supabase/action";
import { isSupabaseConfigured } from "@/lib/supabase/config";

const downloadSchema = z.object({
  documentId: z.string().uuid(),
});

export async function POST(request: NextRequest) {
  if (!isSupabaseConfigured() || !isR2Configured()) {
    return NextResponse.json(
      { error: "Document storage is not configured." },
      { status: 503 },
    );
  }

  const supabase = await createSupabaseActionClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const parsed = downloadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid document ID." }, { status: 400 });
  }

  // RLS guarantees only authorized workspace members can read document metadata
  let { data: doc, error } = await supabase
    .from("document_metadata")
    .select("id, workspace_id, r2_object_key, file_name")
    .eq("id", parsed.data.documentId)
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
      .select("id, workspace_id, r2_object_key, file_name")
      .eq("id", parsed.data.documentId)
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

  const downloadUrl = createR2PresignedUrl({
    method: "GET",
    objectKey: doc.r2_object_key,
    expiresSeconds: 60,
  });

  return NextResponse.json({
    downloadUrl,
    fileName: doc.file_name,
    expiresInSeconds: 60,
  });
}

