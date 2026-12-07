import { after, NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { checkWritableSupportContext } from "@/lib/auth/session";
import { isMissingRelationOrFunctionError } from "@/lib/data/query-error-utils";
import {
  ALLOWED_LEAD_AUDIO_MIME_TYPES,
  MAX_LEAD_AUDIO_BYTES,
} from "@/lib/leads/lead-capture-schema";
import {
  createLeadCaptureServiceRoleClient,
  drainLeadCaptureQueue,
  mapLeadCaptureJobRow,
  type DbLeadCaptureJobRow,
} from "@/lib/leads/lead-capture-worker";
import {
  buildWorkspaceObjectKey,
  inspectFileSignature,
  normalizeR2MimeType,
  validateUploadFileMetadata,
} from "@/lib/r2/client";
import {
  assignDocumentContentHashInSettings,
  computeSha256Hex,
  deleteStorageObject,
  evaluateStorageConfiguration,
  insertDocumentMetadataWithStorageRollback,
  isStorageConfigured,
  putStorageObject,
  removeDocumentContentHashFromSettings,
  verifyActiveUserAndWorkspaceForStorage,
} from "@/lib/storage/service";
import { createSupabaseActionClient } from "@/lib/supabase/action";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { normalizeMobileNumber } from "@/lib/validation/business-constants";

export const maxDuration = 60;

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store, max-age=0" };
const workspaceIdSchema = z.string().uuid();

function resolveAudioMime(rawMime: string, fileName: string): string {
  const normalized = normalizeR2MimeType(rawMime);
  if (ALLOWED_LEAD_AUDIO_MIME_TYPES.has(normalized)) return normalized;
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "webm") return "audio/webm";
  if (ext === "m4a" || ext === "mp4") return "audio/mp4";
  if (ext === "ogg" || ext === "oga") return "audio/ogg";
  if (ext === "mp3") return "audio/mpeg";
  if (ext === "wav") return "audio/wav";
  return normalized;
}

export async function GET(request: NextRequest) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { ok: false, error: "Supabase is not configured." },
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
      { ok: false, error: "Unauthorized" },
      { status: 401, headers: PRIVATE_NO_STORE },
    );
  }

  const workspaceIdParam = request.nextUrl.searchParams.get("workspaceId");
  const limitParam = Number(request.nextUrl.searchParams.get("limit") ?? "15");
  const limit = Number.isFinite(limitParam)
    ? Math.max(1, Math.min(50, Math.round(limitParam)))
    : 15;

  let query = supabase
    .from("lead_capture_jobs")
    .select("*")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (workspaceIdParam && workspaceIdSchema.safeParse(workspaceIdParam).success) {
    query = query.eq("workspace_id", workspaceIdParam);
  }

  const { data: rows, error } = await query;
  if (error) {
    return NextResponse.json(
      {
        ok: false,
        migrationPending: isMissingRelationOrFunctionError(error),
        error: isMissingRelationOrFunctionError(error)
          ? "Lead capture queue migration (20261204000001_lead_capture_jobs.sql) has not been applied yet."
          : "Unable to load lead capture jobs.",
      },
      { status: isMissingRelationOrFunctionError(error) ? 503 : 500, headers: PRIVATE_NO_STORE },
    );
  }

  const nowMs = Date.now();
  const typedRows = (rows ?? []) as DbLeadCaptureJobRow[];
  const hasDrainable = typedRows.some(
    (r) =>
      r.retry_count < r.max_attempts &&
      ((r.status === "queued" && new Date(r.next_retry_at).getTime() <= nowMs) ||
        (r.status === "processing" &&
          (!r.locked_until || new Date(r.locked_until).getTime() < nowMs))),
  );

  if (hasDrainable) {
    after(async () => {
      await drainLeadCaptureQueue({ limit: 5 });
    });
  }

  return NextResponse.json(
    {
      ok: true,
      jobs: typedRows.map((row) => mapLeadCaptureJobRow(row)),
    },
    { status: 200, headers: PRIVATE_NO_STORE },
  );
}

export async function POST(request: NextRequest) {
  const startedAt = Date.now();

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: "Supabase is not configured on this server." },
      { status: 503, headers: PRIVATE_NO_STORE },
    );
  }

  if (!isStorageConfigured()) {
    evaluateStorageConfiguration();
    return NextResponse.json(
      {
        error:
          "Private document storage is required for durable voice lead capture.",
      },
      { status: 503, headers: PRIVATE_NO_STORE },
    );
  }

  // Validate server-side service-role credentials BEFORE reading form data or uploading any audio
  const admin = createLeadCaptureServiceRoleClient();
  if (!admin) {
    return NextResponse.json(
      {
        error:
          "Local server configuration is incomplete: SUPABASE_SERVICE_ROLE_KEY is not configured. Add it to your server environment and restart.",
      },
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
      { error: "Unauthorized. Please sign in and try again." },
      { status: 401, headers: PRIVATE_NO_STORE },
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "Invalid multipart form upload." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const workspaceIdRaw = String(formData.get("workspaceId") ?? "").trim();
  const wsParsed = workspaceIdSchema.safeParse(workspaceIdRaw);
  if (!wsParsed.success) {
    return NextResponse.json(
      { error: "Invalid workspace selection." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }
  const workspaceId = wsParsed.data;

  const phoneRaw = String(formData.get("phoneNumber") ?? "").trim();
  const normalizedMobile = normalizeMobileNumber(phoneRaw);
  if (!phoneRaw || !normalizedMobile || normalizedMobile.length < 7 || normalizedMobile.length > 15) {
    return NextResponse.json(
      { error: "Enter a valid customer phone number (7–15 digits)." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const durationRaw = formData.get("durationSeconds");
  const parsedDuration =
    typeof durationRaw === "string" && durationRaw.trim() !== ""
      ? Math.max(0, Math.round(Number(durationRaw)))
      : null;
  const durationSeconds =
    parsedDuration !== null && Number.isFinite(parsedDuration)
      ? parsedDuration
      : null;

  const supportCheck = await checkWritableSupportContext(supabase, workspaceId);
  if (!supportCheck.allowed) {
    return NextResponse.json(
      { error: supportCheck.reason ?? "Read-only support session." },
      { status: 403, headers: PRIVATE_NO_STORE },
    );
  }

  const wsCheck = await verifyActiveUserAndWorkspaceForStorage(
    supabase,
    user.id,
    workspaceId,
  );
  if (!wsCheck.ok) {
    return NextResponse.json(
      { error: wsCheck.error ?? "Workspace access denied." },
      { status: wsCheck.status, headers: PRIVATE_NO_STORE },
    );
  }

  const fileEntry = formData.get("file");
  if (!(fileEntry instanceof File)) {
    return NextResponse.json(
      { error: "Please record or attach a voice note first." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  if (fileEntry.size <= 0 || fileEntry.size > MAX_LEAD_AUDIO_BYTES) {
    return NextResponse.json(
      { error: "Voice note must be under 15 MB." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const normalizedMime = resolveAudioMime(fileEntry.type, fileEntry.name);
  if (!ALLOWED_LEAD_AUDIO_MIME_TYPES.has(normalizedMime)) {
    return NextResponse.json(
      {
        error:
          "Unsupported audio format. Record or upload WebM, M4A/MP4, OGG, MP3, or WAV audio.",
      },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const metaCheck = validateUploadFileMetadata({
    fileName: fileEntry.name || "voice-note.webm",
    mimeType: normalizedMime,
    fileSizeBytes: fileEntry.size,
  });
  if (!metaCheck.ok || !metaCheck.sanitizedFileName) {
    return NextResponse.json(
      { error: metaCheck.error ?? "Invalid audio filename." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const bytes = new Uint8Array(await fileEntry.arrayBuffer());
  const sig = inspectFileSignature(bytes, normalizedMime);
  if (!sig.ok) {
    return NextResponse.json(
      {
        error:
          sig.error ??
          "Uploaded audio failed file signature validation.",
      },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const contentHash = computeSha256Hex(bytes);

  // Pre-check queue table availability & existing active/completed job for identical audio bytes
  const { data: existingJobs, error: existingErr } = await supabase
    .from("lead_capture_jobs")
    .select("*")
    .eq("workspace_id", workspaceId)
    .eq("content_hash", contentHash)
    .order("created_at", { ascending: false })
    .limit(5);

  if (existingErr) {
    return NextResponse.json(
      {
        error: isMissingRelationOrFunctionError(existingErr)
          ? "Lead capture queue migration (20261204000001_lead_capture_jobs.sql) is not applied yet."
          : "Unable to verify lead capture queue state.",
      },
      { status: 500, headers: PRIVATE_NO_STORE },
    );
  }

  const activeOrDone = ((existingJobs ?? []) as DbLeadCaptureJobRow[]).find(
    (j) => j.status !== "failed",
  );
  if (activeOrDone) {
    return NextResponse.json(
      {
        ok: false,
        duplicate: true,
        error:
          activeOrDone.status === "completed"
            ? "This exact voice recording has already been processed."
            : "This voice recording is already queued or being processed.",
        job: mapLeadCaptureJobRow(activeOrDone),
      },
      { status: 409, headers: PRIVATE_NO_STORE },
    );
  }

  const objectKey = buildWorkspaceObjectKey({
    workspaceId,
    category: "audio_notes",
    fileName: metaCheck.sanitizedFileName,
    objectUuid: crypto.randomUUID(),
  });

  // 1. Store original voice note privately
  const putRes = await putStorageObject(supabase, {
    objectKey,
    body: bytes,
    contentType: normalizedMime,
    contentLength: bytes.byteLength,
  });
  if (!putRes.ok) {
    return NextResponse.json(
      { error: putRes.error ?? "Failed to upload voice note to private storage." },
      { status: putRes.httpStatus, headers: PRIVATE_NO_STORE },
    );
  }

  // 2. Record document metadata (with automatic storage rollback on failure)
  const docRes = await insertDocumentMetadataWithStorageRollback(supabase, {
    userId: user.id,
    workspaceId,
    storageProvider: putRes.provider,
    category: "audio_notes",
    title: `Lead Voice Note (${phoneRaw})`,
    fileName: metaCheck.sanitizedFileName,
    mimeType: normalizedMime,
    fileSizeBytes: fileEntry.size,
    objectKey,
  });
  if (!docRes.ok) {
    return NextResponse.json(
      { error: docRes.error },
      { status: 500, headers: PRIVATE_NO_STORE },
    );
  }

  await assignDocumentContentHashInSettings(
    supabase,
    workspaceId,
    docRes.id,
    contentHash,
  );

  // 3. Enqueue durable lead_capture_jobs record via server-only service_role
  //    (authenticated clients have SELECT-only access and cannot forge or tamper with jobs)
  const jobId = crypto.randomUUID();
  const { data: jobRow, error: jobErr } = await admin
    .from("lead_capture_jobs")
    .insert({
      id: jobId,
      user_id: user.id,
      workspace_id: workspaceId,
      document_id: docRes.id,
      storage_object_key: objectKey,
      file_name: metaCheck.sanitizedFileName,
      mime_type: normalizedMime,
      file_size_bytes: fileEntry.size,
      duration_seconds: durationSeconds,
      content_hash: contentHash,
      phone_number: phoneRaw,
      normalized_mobile: normalizedMobile,
      status: "queued",
      max_attempts: 6,
    })
    .select("*")
    .single();

  if (jobErr || !jobRow) {
    await removeDocumentContentHashFromSettings(supabase, workspaceId, docRes.id).catch(
      () => {},
    );
    await supabase
      .from("document_metadata")
      .delete()
      .eq("id", docRes.id)
      .eq("workspace_id", workspaceId);
    await deleteStorageObject(supabase, putRes.provider, objectKey).catch(() => {});

    return NextResponse.json(
      {
        error: isMissingRelationOrFunctionError(jobErr)
          ? "Lead capture queue migration (20261204000001_lead_capture_jobs.sql) is not applied yet."
          : "Unable to queue background voice lead processing.",
      },
      { status: 500, headers: PRIVATE_NO_STORE },
    );
  }

  // 4. Kick off server-side processing immediately after sending 202 response
  after(async () => {
    await drainLeadCaptureQueue({ limit: 3 });
  });

  return NextResponse.json(
    {
      ok: true,
      uploadMs: Date.now() - startedAt,
      job: mapLeadCaptureJobRow(jobRow as DbLeadCaptureJobRow),
    },
    { status: 202, headers: PRIVATE_NO_STORE },
  );
}

