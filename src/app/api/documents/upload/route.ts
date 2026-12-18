import crypto from "crypto";
import { revalidatePath } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import {
  buildWorkspaceObjectKey,
  inspectFileSignature,
  R2_DIRECT_SERVER_UPLOAD_MAX_BYTES,
  R2_MAX_FILE_BYTES,
  validateUploadFileMetadata,
} from "@/lib/r2/client";
import {
  assignDocumentContentHashInSettings,
  assignDocumentCustomCategoryInSettings,
  computeSha256Hex,
  evaluateStorageConfiguration,
  findActiveDocumentByContentHashInWorkspace,
  insertDocumentMetadataWithStorageRollback,
  isStorageConfigured,
  putStorageObject,
  verifyActiveUserAndWorkspaceForStorage,
} from "@/lib/storage/service";
import { checkWritableSupportContext } from "@/lib/auth/session";
import { createSupabaseActionClient } from "@/lib/supabase/action";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { documentUploadRequestSchema } from "@/lib/validation/business-schemas";

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store, max-age=0" };

function parseOptionalField(val: FormDataEntryValue | null): string | null {
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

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
  if (!(fileEntry instanceof File)) {
    return NextResponse.json(
      { error: "Uploaded file is missing." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const rawTitle = parseOptionalField(formData.get("title")) ?? fileEntry.name;
  const parsed = documentUploadRequestSchema.safeParse({
    workspaceId: parseOptionalField(formData.get("workspaceId")) ?? "",
    category: parseOptionalField(formData.get("category")) ?? "",
    customCategoryId: parseOptionalField(formData.get("customCategoryId")),
    sourceDocumentId: parseOptionalField(formData.get("sourceDocumentId")),
    title: rawTitle,
    fileName: fileEntry.name,
    mimeType: fileEntry.type || "application/octet-stream",
    fileSizeBytes: fileEntry.size,
    personId: parseOptionalField(formData.get("personId")),
    transactionId: parseOptionalField(formData.get("transactionId")),
    projectId: parseOptionalField(formData.get("projectId")),
    propertyId: parseOptionalField(formData.get("propertyId")),
    leadId: parseOptionalField(formData.get("leadId")),
    projectFolderId: parseOptionalField(formData.get("projectFolderId")),
    folderId: parseOptionalField(formData.get("folderId")),
    collectionId: parseOptionalField(formData.get("collectionId")),
    docSection: parseOptionalField(formData.get("docSection")),
    isPersonalVault:
      parseOptionalField(formData.get("isPersonalVault")) === "true",
  });

  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid upload metadata." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  if (fileEntry.size > R2_MAX_FILE_BYTES) {
    return NextResponse.json(
      { error: "File exceeds maximum 50 MB limit." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  if (fileEntry.size > R2_DIRECT_SERVER_UPLOAD_MAX_BYTES) {
    return NextResponse.json(
      {
        error:
          "Files larger than 4 MB must use the signed multi-step upload endpoint.",
      },
      { status: 413, headers: PRIVATE_NO_STORE },
    );
  }

  const fileValidation = validateUploadFileMetadata({
    fileName: parsed.data.fileName,
    mimeType: parsed.data.mimeType,
    fileSizeBytes: fileEntry.size,
  });

  if (
    !fileValidation.ok ||
    !fileValidation.normalizedMimeType ||
    !fileValidation.sanitizedFileName
  ) {
    return NextResponse.json(
      { error: fileValidation.error ?? "Unsupported file type or name." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const authCheck = await verifyActiveUserAndWorkspaceForStorage(
    supabase,
    user.id,
    parsed.data.workspaceId,
  );
  if (!authCheck.ok) {
    return NextResponse.json(
      { error: authCheck.error },
      { status: authCheck.status, headers: PRIVATE_NO_STORE },
    );
  }

  const bytes = new Uint8Array(await fileEntry.arrayBuffer());
  if (bytes.byteLength <= 0 || bytes.byteLength > R2_MAX_FILE_BYTES) {
    return NextResponse.json(
      { error: "Uploaded file payload size is invalid." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const signatureCheck = inspectFileSignature(
    bytes,
    fileValidation.normalizedMimeType,
  );
  if (!signatureCheck.ok) {
    return NextResponse.json(
      {
        error:
          signatureCheck.error ?? "Uploaded file signature verification failed.",
      },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const contentHash = computeSha256Hex(bytes);
  const existingDuplicate = await findActiveDocumentByContentHashInWorkspace(
    supabase,
    parsed.data.workspaceId,
    contentHash,
    {
      destination: {
        folderId: parsed.data.folderId ?? null,
        collectionId: parsed.data.collectionId ?? null,
        projectId: parsed.data.projectId ?? null,
        propertyId: parsed.data.propertyId ?? null,
        docSection: parsed.data.docSection ?? null,
        isPersonalVault: parsed.data.isPersonalVault ?? false,
        title: parsed.data.title,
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
    workspaceId: parsed.data.workspaceId,
    category: parsed.data.category,
    fileName: fileValidation.sanitizedFileName,
    objectUuid: crypto.randomUUID(),
  });

  const putRes = await putStorageObject(supabase, {
    objectKey,
    body: bytes,
    contentType: fileValidation.normalizedMimeType,
    contentLength: bytes.byteLength,
  });

  if (!putRes.ok) {
    return NextResponse.json(
      { error: putRes.error, code: putRes.code },
      { status: putRes.httpStatus, headers: PRIVATE_NO_STORE },
    );
  }

  const dbRes = await insertDocumentMetadataWithStorageRollback(supabase, {
    userId: user.id,
    workspaceId: parsed.data.workspaceId,
    storageProvider: putRes.provider,
    category: parsed.data.category,
    title: parsed.data.title,
    fileName: fileValidation.sanitizedFileName,
    mimeType: fileValidation.normalizedMimeType,
    fileSizeBytes: bytes.byteLength,
    objectKey,
    personId: parsed.data.personId ?? null,
    transactionId: parsed.data.transactionId ?? null,
    projectId: parsed.data.projectId ?? null,
    propertyId: parsed.data.propertyId ?? null,
    leadId: parsed.data.leadId ?? null,
    projectFolderId: parsed.data.projectFolderId ?? null,
    folderId: parsed.data.folderId ?? null,
    collectionId: parsed.data.collectionId ?? null,
    docSection: parsed.data.docSection ?? null,
    isPersonalVault: parsed.data.isPersonalVault ?? false,
  });

  if (!dbRes.ok) {
    return NextResponse.json(
      { error: dbRes.error },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  if (parsed.data.customCategoryId) {
    await assignDocumentCustomCategoryInSettings(
      supabase,
      parsed.data.workspaceId,
      dbRes.id,
      parsed.data.customCategoryId,
    );
  }
  await assignDocumentContentHashInSettings(
    supabase,
    parsed.data.workspaceId,
    dbRes.id,
    contentHash,
  );

  revalidatePath("/");
  revalidatePath("/documents");
  revalidatePath("/money");
  revalidatePath("/people");
  if (parsed.data.transactionId) {
    revalidatePath(`/money/${parsed.data.transactionId}`);
  }
  if (parsed.data.personId) {
    revalidatePath(`/people/${parsed.data.personId}`);
  }
  if (parsed.data.propertyId) {
    revalidatePath("/properties");
    revalidatePath(`/properties/${parsed.data.propertyId}`);
  }
  if (parsed.data.leadId) {
    revalidatePath(`/leads/${parsed.data.leadId}`);
  }

  return NextResponse.json(
    {
      ok: true,
      documentId: dbRes.id,
      objectKey,
      storageProvider: putRes.provider,
      fileName: fileValidation.sanitizedFileName,
      mimeType: fileValidation.normalizedMimeType,
      fileSizeBytes: bytes.byteLength,
    },
    { status: 201, headers: PRIVATE_NO_STORE },
  );
}
