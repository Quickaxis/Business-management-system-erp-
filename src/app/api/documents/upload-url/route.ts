import crypto from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import {
  buildWorkspaceObjectKey,
  classifyR2Error,
  validateUploadFileMetadata,
} from "@/lib/r2/client";
import {
  createStorageSignedUpload,
  evaluateStorageConfiguration,
  findActiveDocumentByContentHashInWorkspace,
  isStorageConfigured,
  signStorageUploadIntentToken,
  verifyActiveUserAndWorkspaceForStorage,
} from "@/lib/storage/service";
import { checkWritableSupportContext } from "@/lib/auth/session";
import { createSupabaseActionClient } from "@/lib/supabase/action";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { documentUploadRequestSchema } from "@/lib/validation/business-schemas";

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store, max-age=0" };

export async function POST(request: NextRequest) {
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
          `${cfg.providerLabel} storage is not configured yet.`,
        missing: cfg.missingEnvVars,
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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const parsed = documentUploadRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid upload request." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const {
    workspaceId,
    category,
    customCategoryId,
    sourceDocumentId,
    title,
    fileName,
    mimeType,
    fileSizeBytes,
    personId,
    transactionId,
    projectId,
  } = parsed.data;

  const fileValidation = validateUploadFileMetadata({
    fileName,
    mimeType,
    fileSizeBytes,
  });

  if (
    !fileValidation.ok ||
    !fileValidation.normalizedMimeType ||
    !fileValidation.sanitizedFileName
  ) {
    return NextResponse.json(
      { error: fileValidation.error ?? "Unsupported file type or size." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const authCheck = await verifyActiveUserAndWorkspaceForStorage(
    supabase,
    user.id,
    workspaceId,
  );
  if (!authCheck.ok) {
    return NextResponse.json(
      { error: authCheck.error },
      { status: authCheck.status, headers: PRIVATE_NO_STORE },
    );
  }

  const rawContentHash =
    body &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    typeof (body as Record<string, unknown>).contentHash === "string"
      ? ((body as Record<string, unknown>).contentHash as string).trim().toLowerCase()
      : null;
  const contentHash =
    rawContentHash && /^[a-f0-9]{64}$/.test(rawContentHash)
      ? rawContentHash
      : null;

  const existingDuplicate = await findActiveDocumentByContentHashInWorkspace(
    supabase,
    workspaceId,
    contentHash,
    {
      destination: {
        folderId: parsed.data.folderId ?? null,
        collectionId: parsed.data.collectionId ?? null,
        projectId: projectId ?? null,
        propertyId: parsed.data.propertyId ?? null,
        docSection: parsed.data.docSection ?? null,
        isPersonalVault: parsed.data.isPersonalVault ?? false,
        title,
      },
    },
  );
  if (existingDuplicate) {
    return NextResponse.json(
      {
        ok: true,
        duplicateOfExisting: true,
        documentId: existingDuplicate.id,
        objectKey: existingDuplicate.objectKey,
        fileName: existingDuplicate.fileName,
        mimeType: existingDuplicate.mimeType,
        fileSizeBytes: existingDuplicate.fileSizeBytes,
      },
      { status: 200, headers: PRIVATE_NO_STORE },
    );
  }

  const objectKey = buildWorkspaceObjectKey({
    workspaceId,
    category,
    fileName: fileValidation.sanitizedFileName,
    objectUuid: crypto.randomUUID(),
  });

  try {
    const expiresSeconds = 120;
    const intentRes = await createStorageSignedUpload(supabase, {
      objectKey,
      expiresSeconds,
      contentType: fileValidation.normalizedMimeType,
      contentLength: fileSizeBytes,
    });

    if (!intentRes.ok) {
      return NextResponse.json(
        { error: intentRes.error, code: intentRes.code },
        { status: intentRes.httpStatus, headers: PRIVATE_NO_STORE },
      );
    }

    const uploadToken = signStorageUploadIntentToken({
      provider: intentRes.provider,
      userId: user.id,
      workspaceId,
      objectKey,
      category,
      customCategoryId: customCategoryId ?? null,
      sourceDocumentId: sourceDocumentId ?? null,
      contentHash,
      title,
      fileName: fileValidation.sanitizedFileName,
      mimeType: fileValidation.normalizedMimeType,
      fileSizeBytes,
      personId: personId ?? null,
      transactionId: transactionId ?? null,
      projectId: projectId ?? null,
      propertyId: parsed.data.propertyId ?? null,
      projectFolderId: parsed.data.projectFolderId ?? null,
      folderId: parsed.data.folderId ?? null,
      collectionId: parsed.data.collectionId ?? null,
      docSection: parsed.data.docSection ?? null,
      isPersonalVault: parsed.data.isPersonalVault ?? false,
      exp: Date.now() + expiresSeconds * 1000 * 2,
    });

    return NextResponse.json(
      {
        provider: intentRes.provider,
        uploadMode: intentRes.uploadMode,
        uploadUrl: intentRes.uploadUrl,
        signedToken: intentRes.signedToken ?? null,
        objectPath: intentRes.objectPath ?? objectKey,
        bucketId: intentRes.bucketId ?? null,
        uploadToken,
        mimeType: fileValidation.normalizedMimeType,
        expiresInSeconds: expiresSeconds,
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
