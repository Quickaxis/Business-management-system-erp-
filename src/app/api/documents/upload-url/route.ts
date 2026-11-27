import crypto from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import {
  createR2PresignedUrl,
  getMissingR2EnvVars,
  isR2Configured,
  R2_ALLOWED_EXTENSIONS,
  R2_ALLOWED_MIME_TYPES,
  R2_MAX_FILE_BYTES,
} from "@/lib/r2/client";
import { createSupabaseActionClient } from "@/lib/supabase/action";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { documentUploadRequestSchema } from "@/lib/validation/business-schemas";

export async function POST(request: NextRequest) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: "Supabase is not configured." },
      { status: 503 },
    );
  }

  if (!isR2Configured()) {
    return NextResponse.json(
      {
        error: "Cloudflare R2 storage credentials are not configured yet.",
        missing: getMissingR2EnvVars(),
      },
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

  const parsed = documentUploadRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid upload request." },
      { status: 400 },
    );
  }

  const { workspaceId, category, fileName, mimeType, fileSizeBytes } =
    parsed.data;

  if (fileSizeBytes > R2_MAX_FILE_BYTES) {
    return NextResponse.json(
      { error: "File exceeds maximum 15 MB limit." },
      { status: 400 },
    );
  }

  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  if (
    !R2_ALLOWED_MIME_TYPES.has(mimeType.toLowerCase()) ||
    !R2_ALLOWED_EXTENSIONS.has(ext)
  ) {
    return NextResponse.json(
      { error: "Unsupported file type or extension." },
      { status: 400 },
    );
  }

  // Verify user membership in target workspace via RLS
  const { data: ws } = await supabase
    .from("workspaces")
    .select("id")
    .eq("id", workspaceId)
    .maybeSingle();

  if (!ws) {
    return NextResponse.json(
      { error: "Not authorized for the selected workspace." },
      { status: 403 },
    );
  }

  const safeBaseName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
  const objectKey = `workspaces/${workspaceId}/${category}/${crypto.randomUUID()}-${safeBaseName}`;

  const uploadUrl = createR2PresignedUrl({
    method: "PUT",
    objectKey,
    expiresSeconds: 120,
    contentType: mimeType,
  });

  return NextResponse.json({
    uploadUrl,
    objectKey,
    expiresInSeconds: 120,
  });
}

