import { after, NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { checkWritableSupportContext } from "@/lib/auth/session";
import { isMissingRelationOrFunctionError } from "@/lib/data/query-error-utils";
import { drainPaymentScanQueue, mapScanJobRow } from "@/lib/money/scan-job-worker";
import { checkScreenshotDuplicateInWorkspace } from "@/lib/money/scan-duplicate-server";
import {
  ALLOWED_SCAN_IMAGE_MIME_TYPES,
  MAX_SCAN_IMAGE_BYTES,
} from "@/lib/money/scan-payment-schema";
import {
  buildWorkspaceObjectKey,
  inspectFileSignature,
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

export const maxDuration = 60;

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store, max-age=0" };
const workspaceIdSchema = z.string().uuid();

function normalizeImageMime(rawMime: string, fileName: string): string {
  const lower = rawMime.trim().toLowerCase();
  if (lower === "image/jpg") return "image/jpeg";
  if (ALLOWED_SCAN_IMAGE_MIME_TYPES.has(lower)) return lower;
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  return lower;
}

export async function GET(request: NextRequest) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: "Supabase is not configured." },
      { status: 503, headers: PRIVATE_NO_STORE },
    );
  }

  const supabase = await createSupabaseActionClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();
  if (authError || !user) {
    console.warn("[scan-jobs] POST auth failed", {
      hasAuthError: Boolean(authError),
    });
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: PRIVATE_NO_STORE },
    );
  }

  const url = new URL(request.url);
  const workspaceIdParam = url.searchParams.get("workspaceId");
  const parsedWs =
    workspaceIdParam && workspaceIdSchema.safeParse(workspaceIdParam).success
      ? workspaceIdParam
      : null;

  let query = supabase
    .from("payment_scan_jobs")
    .select("*")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(15);

  if (parsedWs) {
    query = query.eq("workspace_id", parsedWs);
  }

  const { data, error } = await query;
  if (error) {
    if (isMissingRelationOrFunctionError(error)) {
      return NextResponse.json(
        { jobs: [], schemaPending: true },
        { status: 200, headers: PRIVATE_NO_STORE },
      );
    }
    return NextResponse.json(
      { error: "Unable to load background scan jobs." },
      { status: 500, headers: PRIVATE_NO_STORE },
    );
  }

  const rows = data ?? [];
  const hasDueOrStale = rows.some(
    (r) =>
      r.status === "queued" ||
      (r.status === "processing" &&
        (!r.locked_until || new Date(r.locked_until).getTime() < Date.now())),
  );

  if (hasDueOrStale) {
    after(async () => {
      await drainPaymentScanQueue({ limit: 5 });
    });
  }

  return NextResponse.json(
    {
      jobs: rows.map((r) => mapScanJobRow(r)),
      schemaPending: false,
    },
    { status: 200, headers: PRIVATE_NO_STORE },
  );
}

export async function POST(request: NextRequest) {
  const startedAt = Date.now();
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: "Supabase is not configured." },
      { status: 503, headers: PRIVATE_NO_STORE },
    );
  }

  if (!isStorageConfigured()) {
    const cfg = evaluateStorageConfiguration(process.env);
    return NextResponse.json(
      {
        error:
          cfg.configError ??
          `${cfg.providerLabel} storage is not configured for durable background scanning.`,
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
    console.warn("[scan-jobs] POST auth failed", {
      hasAuthError: Boolean(authError),
    });
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: PRIVATE_NO_STORE },
    );
  }

  const supportCheck = await checkWritableSupportContext(supabase, user.id);
  if (!supportCheck.allowed) {
    return NextResponse.json(
      { error: supportCheck.reason },
      { status: 403, headers: PRIVATE_NO_STORE },
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "Expected multipart/form-data upload payload." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const fileEntry = formData.get("file");
  const rawWorkspaceId = formData.get("workspaceId");
  if (!(fileEntry instanceof File)) {
    return NextResponse.json(
      { error: "Payment screenshot file is required." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const wsParsed = workspaceIdSchema.safeParse(
    typeof rawWorkspaceId === "string" ? rawWorkspaceId.trim() : "",
  );
  if (!wsParsed.success) {
    return NextResponse.json(
      { error: "Select a valid General or Company workspace before uploading." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }
  const workspaceId = wsParsed.data;

  const access = await verifyActiveUserAndWorkspaceForStorage(
    supabase,
    user.id,
    workspaceId,
  );
  if (!access.ok) {
    return NextResponse.json(
      { error: access.error },
      { status: access.status, headers: PRIVATE_NO_STORE },
    );
  }

  const normalizedMime = normalizeImageMime(fileEntry.type, fileEntry.name);
  if (!ALLOWED_SCAN_IMAGE_MIME_TYPES.has(normalizedMime)) {
    return NextResponse.json(
      {
        error:
          "Unsupported image format. Upload a PNG, JPG, JPEG, or WebP payment screenshot.",
      },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  if (fileEntry.size <= 0 || fileEntry.size > MAX_SCAN_IMAGE_BYTES) {
    return NextResponse.json(
      { error: "Screenshot must be between 1 byte and 10 MB." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const metaCheck = validateUploadFileMetadata({
    fileName: fileEntry.name,
    mimeType: normalizedMime,
    fileSizeBytes: fileEntry.size,
  });
  if (!metaCheck.ok || !metaCheck.sanitizedFileName) {
    return NextResponse.json(
      { error: metaCheck.error ?? "Invalid screenshot filename." },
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
          "Uploaded file signature does not match a valid PNG, JPEG, or WebP image.",
      },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const contentHash = computeSha256Hex(bytes);

  // Check migration availability & existing duplicate/queued/processing state BEFORE uploading or creating documents
  const dupCheck = await checkScreenshotDuplicateInWorkspace({
    supabase,
    workspaceId,
    contentHash,
  });

  if (dupCheck.migrationMissing) {
    return NextResponse.json(
      {
        error:
          "Background scan queue migration (20261203000001_payment_scan_jobs.sql) is not applied yet.",
      },
      { status: 500, headers: PRIVATE_NO_STORE },
    );
  }

  if (!dupCheck.ok) {
    return NextResponse.json(
      { error: dupCheck.error ?? "Invalid screenshot hash." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  if (dupCheck.result.isDuplicate) {
    return NextResponse.json(
      {
        ok: false,
        duplicate: true,
        duplicateKind: dupCheck.result.duplicateKind,
        error:
          dupCheck.result.message ??
          "This screenshot has already been uploaded.",
        duplicateJob: dupCheck.result.duplicateJob,
        duplicateDocument: dupCheck.result.duplicateDocument,
        duplicateTransaction: dupCheck.result.duplicateTransaction,
      },
      { status: 409, headers: PRIVATE_NO_STORE },
    );
  }

  const objectKey = buildWorkspaceObjectKey({
    workspaceId,
    category: "payment_proofs",
    fileName: metaCheck.sanitizedFileName,
    objectUuid: crypto.randomUUID(),
  });

  // 1. Upload original full-quality screenshot to private storage
  const putRes = await putStorageObject(supabase, {
    objectKey,
    body: bytes,
    contentType: normalizedMime,
    contentLength: bytes.byteLength,
  });
  if (!putRes.ok) {
    console.warn("[scan-jobs] POST storage upload failed", {
      code: putRes.code,
      httpStatus: putRes.httpStatus,
      error: putRes.error,
    });
    return NextResponse.json(
      { error: putRes.error ?? "Failed to upload screenshot to private storage." },
      { status: putRes.httpStatus, headers: PRIVATE_NO_STORE },
    );
  }

  // 2. Record private document row (automatically rolls back storage object if DB fails)
  const docRes = await insertDocumentMetadataWithStorageRollback(supabase, {
    userId: user.id,
    workspaceId,
    storageProvider: putRes.provider,
    category: "payment_proofs",
    title: `Payment Screenshot (Queued AI Scan) — ${metaCheck.sanitizedFileName}`,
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

  // 3. Create durable payment_scan_jobs row
  const jobId = crypto.randomUUID();
  const { data: jobRow, error: jobErr } = await supabase
    .from("payment_scan_jobs")
    .insert({
      id: jobId,
      user_id: user.id,
      workspace_id: workspaceId,
      document_id: docRes.id,
      storage_object_key: objectKey,
      file_name: metaCheck.sanitizedFileName,
      mime_type: normalizedMime,
      file_size_bytes: fileEntry.size,
      content_hash: contentHash,
      status: "queued",
    })
    .select("*")
    .single();

  if (jobErr || !jobRow) {
    console.warn("[scan-jobs] POST queue insert failed", {
      code: jobErr?.code ?? "unknown",
    });
    // Roll back document hash, metadata row, and storage object so failed queue inserts
    // never leave orphaned "Queued AI Scan" documents that cause false duplicates.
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
          ? "Background scan queue migration (20261203000001_payment_scan_jobs.sql) is not applied yet."
          : "Unable to queue background scan job.",
      },
      { status: 500, headers: PRIVATE_NO_STORE },
    );
  }

  // 4. Immediately kick background worker after HTTP response flushes
  after(async () => {
    await drainPaymentScanQueue({ limit: 3 });
  });

  const uploadMs = Date.now() - startedAt;
  console.info("[scan-jobs] POST queued", {
    jobId: jobRow.id,
    workspaceId,
    uploadMs,
  });

  return NextResponse.json(
    {
      ok: true,
      uploadMs,
      job: mapScanJobRow(jobRow),
    },
    { status: 202, headers: PRIVATE_NO_STORE },
  );
}
