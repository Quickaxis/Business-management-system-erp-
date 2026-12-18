import { revalidatePath } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  inspectFileSignature,
  isValidWorkspaceObjectKey,
  R2_MAX_FILE_BYTES,
  validateUploadFileMetadata,
} from "@/lib/r2/client";
import {
  assignDocumentContentHashInSettings,
  assignDocumentCustomCategoryInSettings,
  deleteStorageObject,
  findActiveDocumentByContentHashInWorkspace,
  getStorageObjectHeaderBytes,
  headStorageObject,
  insertDocumentMetadataWithStorageRollback,
  isStorageConfigured,
  verifyActiveUserAndWorkspaceForStorage,
  verifyStorageUploadIntentToken,
} from "@/lib/storage/service";
import { checkWritableSupportContext } from "@/lib/auth/session";
import { createSupabaseActionClient } from "@/lib/supabase/action";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import type { DocumentCategory } from "@/types/workspace";

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store, max-age=0" };

const completeSchema = z.object({
  uploadToken: z.string().trim().min(20).max(4000),
});

export async function POST(request: NextRequest) {
  if (!isSupabaseConfigured() || !isStorageConfigured()) {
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

  const parsed = completeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Missing upload verification token." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const tokenCheck = verifyStorageUploadIntentToken(
    parsed.data.uploadToken,
    user.id,
  );
  if (!tokenCheck.ok) {
    return NextResponse.json(
      { error: tokenCheck.error },
      { status: 403, headers: PRIVATE_NO_STORE },
    );
  }

  const intent = tokenCheck.payload;
  if (!isValidWorkspaceObjectKey(intent.objectKey, intent.workspaceId)) {
    return NextResponse.json(
      { error: "Invalid storage object key." },
      { status: 403, headers: PRIVATE_NO_STORE },
    );
  }

  const metaValidation = validateUploadFileMetadata({
    fileName: intent.fileName,
    mimeType: intent.mimeType,
    fileSizeBytes: intent.fileSizeBytes,
  });
  if (
    !metaValidation.ok ||
    !metaValidation.normalizedMimeType ||
    !metaValidation.sanitizedFileName
  ) {
    return NextResponse.json(
      { error: metaValidation.error ?? "Invalid upload metadata." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const authCheck = await verifyActiveUserAndWorkspaceForStorage(
    supabase,
    user.id,
    intent.workspaceId,
  );
  if (!authCheck.ok) {
    return NextResponse.json(
      { error: authCheck.error },
      { status: authCheck.status, headers: PRIVATE_NO_STORE },
    );
  }

  const headRes = await headStorageObject(
    supabase,
    intent.provider,
    intent.objectKey,
  );
  if (!headRes.ok) {
    return NextResponse.json(
      { error: headRes.error, code: headRes.code },
      { status: headRes.httpStatus, headers: PRIVATE_NO_STORE },
    );
  }

  const effectiveSize =
    headRes.contentLength > 0 ? headRes.contentLength : intent.fileSizeBytes;
  if (effectiveSize <= 0 || effectiveSize > R2_MAX_FILE_BYTES) {
    await deleteStorageObject(supabase, intent.provider, intent.objectKey);
    return NextResponse.json(
      { error: "Uploaded object size exceeds permitted bounds and was removed." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const headerBytesRes = await getStorageObjectHeaderBytes(
    supabase,
    intent.provider,
    intent.objectKey,
    64,
  );
  if (!headerBytesRes.ok) {
    return NextResponse.json(
      { error: headerBytesRes.error, code: headerBytesRes.code },
      { status: headerBytesRes.httpStatus, headers: PRIVATE_NO_STORE },
    );
  }

  const sigCheck = inspectFileSignature(
    headerBytesRes.bytes,
    metaValidation.normalizedMimeType,
  );
  if (!sigCheck.ok) {
    await deleteStorageObject(supabase, intent.provider, intent.objectKey);
    return NextResponse.json(
      { error: sigCheck.error ?? "Uploaded file signature verification failed." },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  const existingDuplicate = await findActiveDocumentByContentHashInWorkspace(
    supabase,
    intent.workspaceId,
    intent.contentHash,
    {
      destination: {
        folderId: intent.folderId ?? null,
        collectionId: intent.collectionId ?? null,
        projectId: intent.projectId ?? null,
        propertyId: intent.propertyId ?? null,
        docSection: intent.docSection ?? null,
        isPersonalVault: intent.isPersonalVault ?? false,
        title: intent.title,
      },
    },
  );
  if (existingDuplicate) {
    await deleteStorageObject(supabase, intent.provider, intent.objectKey);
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

  const dbRes = await insertDocumentMetadataWithStorageRollback(supabase, {
    userId: user.id,
    workspaceId: intent.workspaceId,
    storageProvider: intent.provider,
    category: intent.category as DocumentCategory,
    title: intent.title,
    fileName: metaValidation.sanitizedFileName,
    mimeType: metaValidation.normalizedMimeType,
    fileSizeBytes: effectiveSize,
    objectKey: intent.objectKey,
    personId: intent.personId,
    transactionId: intent.transactionId,
    projectId: intent.projectId,
    propertyId: intent.propertyId ?? null,
    projectFolderId: intent.projectFolderId ?? null,
    folderId: intent.folderId ?? null,
    collectionId: intent.collectionId ?? null,
    docSection: intent.docSection ?? null,
    isPersonalVault: intent.isPersonalVault ?? false,
  });

  if (!dbRes.ok) {
    return NextResponse.json(
      { error: dbRes.error },
      { status: 400, headers: PRIVATE_NO_STORE },
    );
  }

  if (intent.customCategoryId) {
    await assignDocumentCustomCategoryInSettings(
      supabase,
      intent.workspaceId,
      dbRes.id,
      intent.customCategoryId,
    );
  }
  await assignDocumentContentHashInSettings(
    supabase,
    intent.workspaceId,
    dbRes.id,
    intent.contentHash,
  );

  revalidatePath("/");
  revalidatePath("/documents");
  revalidatePath("/money");
  revalidatePath("/people");
  if (intent.transactionId) {
    revalidatePath(`/money/${intent.transactionId}`);
  }
  if (intent.personId) {
    revalidatePath(`/people/${intent.personId}`);
  }

  return NextResponse.json(
    {
      ok: true,
      documentId: dbRes.id,
      objectKey: intent.objectKey,
      storageProvider: intent.provider,
      fileName: metaValidation.sanitizedFileName,
      mimeType: metaValidation.normalizedMimeType,
      fileSizeBytes: effectiveSize,
    },
    { status: 201, headers: PRIVATE_NO_STORE },
  );
}
