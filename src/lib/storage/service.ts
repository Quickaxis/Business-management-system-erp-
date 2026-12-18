import "server-only";
import crypto from "crypto";
import { createClient } from "@supabase/supabase-js";
import {
  isMissingColumnError,
  isMissingRelationOrFunctionError,
} from "@/lib/data/query-error-utils";
import { getSupabasePublicConfig } from "@/lib/supabase/config";
import {
  createR2PresignedUrl,
  deleteR2Object,
  getR2Config,
  getR2ObjectHeaderBytes,
  getR2ObjectStream,
  headR2Object,
  isR2Configured,
  isValidWorkspaceObjectKey,
  putR2Object,
  verifyR2BucketHealth,
} from "@/lib/r2/client";
import type { R2ErrorCode } from "@/lib/r2/storage-validation";
import {
  evaluateStorageConfiguration,
  getStorageProviderLabel,
  resolveActiveStorageProvider,
  resolveSupabaseStorageBucket,
  sanitizeStorageErrorMessage,
  type StorageHealthStatus,
  type StorageProviderId,
} from "@/lib/storage/provider-config";
import {
  createSupabaseSignedDownloadWithClient,
  createSupabaseSignedUploadWithClient,
  deleteSupabaseObjectWithClient,
  getSupabaseObjectHeaderBytesWithClient,
  getSupabaseObjectStreamWithClient,
  headSupabaseObjectWithClient,
  probeSupabaseBucketHealthWithClient,
  putSupabaseObjectWithClient,
  type SupabaseStorageClientLike,
} from "@/lib/storage/supabase-provider";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { DocumentCategory } from "@/types/workspace";

export {
  evaluateStorageConfiguration,
  getStorageProviderLabel,
  resolveActiveStorageProvider,
  resolveSupabaseStorageBucket,
  sanitizeStorageErrorMessage,
  type StorageHealthState,
  type StorageHealthStatus,
  type StorageProviderId,
  type StorageProviderResolution,
} from "@/lib/storage/provider-config";

type ServerSupabaseClient = Awaited<
  ReturnType<typeof createSupabaseServerClient>
>;

const HEALTH_CACHE_TTL_MS = 30_000;

interface CachedProviderHealth {
  cacheKey: string;
  checkedAtMs: number;
  snapshot: StorageHealthStatus;
}

const globalForStorage = globalThis as unknown as {
  __businessOsStorageHealthCache?: CachedProviderHealth;
};

export function getActiveStorageProvider(): StorageProviderId {
  return resolveActiveStorageProvider(process.env).provider;
}

export function isStorageConfigured(): boolean {
  return evaluateStorageConfiguration(process.env).valid;
}

export function isProviderAvailable(provider: StorageProviderId): boolean {
  if (provider === "r2") {
    return isR2Configured();
  }
  const cfg = evaluateStorageConfiguration({
    ...process.env,
    STORAGE_PROVIDER: "supabase",
  });
  return cfg.valid;
}

function asSupabaseStorageClient(
  supabase: ServerSupabaseClient,
): SupabaseStorageClientLike {
  return supabase.storage as unknown as SupabaseStorageClientLike;
}

const UUID_PATH_RE =
  /^workspaces\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//i;

/**
 * Returns the normal RLS-scoped Supabase Storage client for workspace members.
 * If the caller is an active Platform Super Admin in a verified DB support
 * session for the object's exact workspace UUID, uses a server-only storage
 * client scoped strictly to that validated workspace object path.
 */
async function resolveSupabaseStorageClientForObjectKey(
  supabase: ServerSupabaseClient,
  objectKey: string,
): Promise<SupabaseStorageClientLike> {
  const match = UUID_PATH_RE.exec(objectKey);
  const workspaceId = match?.[1];
  if (!workspaceId || !isValidWorkspaceObjectKey(objectKey, workspaceId)) {
    return asSupabaseStorageClient(supabase);
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return asSupabaseStorageClient(supabase);
  }

  const { data: memberRow } = await supabase
    .from("workspace_members")
    .select("workspace_id")
    .eq("workspace_id", workspaceId)
    .eq("user_id", user.id)
    .eq("status", "active")
    .maybeSingle();

  if (memberRow) {
    return asSupabaseStorageClient(supabase);
  }

  const { data: verifyData } = await supabase.rpc(
    "platform_verify_active_support_session",
    { p_workspace_id: workspaceId },
  );
  if ((verifyData as { active?: boolean } | null)?.active !== true) {
    return asSupabaseStorageClient(supabase);
  }

  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const publicCfg = getSupabasePublicConfig();
  if (!serviceRoleKey || !publicCfg) {
    return asSupabaseStorageClient(supabase);
  }

  const adminClient = createClient(publicCfg.url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return adminClient.storage as unknown as SupabaseStorageClientLike;
}

export async function verifyActiveStorageHealth(options?: {
  forceRefresh?: boolean;
  supabase?: ServerSupabaseClient;
}): Promise<StorageHealthStatus> {
  const resolution = evaluateStorageConfiguration(process.env);
  const cacheKey = `${resolution.provider}:${resolution.bucketId}:${resolution.valid}`;

  if (!options?.forceRefresh) {
    const cached = globalForStorage.__businessOsStorageHealthCache;
    if (cached && cached.cacheKey === cacheKey && Date.now() - cached.checkedAtMs < HEALTH_CACHE_TTL_MS) {
      return cached.snapshot;
    }
  }

  let snapshot: StorageHealthStatus;

  if (!resolution.configured) {
    snapshot = {
      activeProvider: resolution.provider,
      providerLabel: resolution.providerLabel,
      bucketId: resolution.bucketId || null,
      configured: false,
      validConfig: false,
      missingEnvVars: resolution.missingEnvVars,
      status: "not_configured",
      bucketReachable: false,
      uploadDownloadAvailable: false,
      latencyMs: null,
      lastVerifiedAt: null,
      errorMessage: resolution.configError,
    };
  } else if (!resolution.valid) {
    snapshot = {
      activeProvider: resolution.provider,
      providerLabel: resolution.providerLabel,
      bucketId: resolution.bucketId || null,
      configured: true,
      validConfig: false,
      missingEnvVars: resolution.missingEnvVars,
      status: "invalid_config",
      bucketReachable: false,
      uploadDownloadAvailable: false,
      latencyMs: null,
      lastVerifiedAt: null,
      errorMessage: resolution.configError,
    };
  } else if (resolution.provider === "r2") {
    const r2Health = await verifyR2BucketHealth({
      forceRefresh: options?.forceRefresh,
    });
    const r2Cfg = getR2Config();
    snapshot = {
      activeProvider: "r2",
      providerLabel: "Cloudflare R2",
      bucketId: r2Cfg?.bucketName ?? null,
      configured: r2Health.configured,
      validConfig: r2Health.validConfig,
      missingEnvVars: r2Health.missingEnvVars,
      status: r2Health.status,
      bucketReachable: r2Health.bucketReachable,
      uploadDownloadAvailable: r2Health.uploadDownloadAvailable,
      latencyMs: r2Health.latencyMs,
      lastVerifiedAt: r2Health.lastVerifiedAt,
      errorMessage: r2Health.errorMessage,
    };
  } else {
    const supabase = options?.supabase ?? (await createSupabaseServerClient());
    snapshot = await probeSupabaseBucketHealthWithClient({
      env: process.env,
      storageClient: asSupabaseStorageClient(supabase),
    });
  }

  globalForStorage.__businessOsStorageHealthCache = {
    cacheKey,
    checkedAtMs: Date.now(),
    snapshot,
  };

  return snapshot;
}

export interface StorageUploadIntentPayload {
  provider: StorageProviderId;
  userId: string;
  workspaceId: string;
  objectKey: string;
  category: string;
  customCategoryId?: string | null;
  sourceDocumentId?: string | null;
  contentHash?: string | null;
  title: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  personId: string | null;
  transactionId: string | null;
  projectId: string | null;
  propertyId?: string | null;
  projectFolderId?: string | null;
  folderId?: string | null;
  collectionId?: string | null;
  docSection?: string | null;
  isPersonalVault?: boolean;
  exp: number;
}

export function computeSha256Hex(bytes: Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex").toLowerCase();
}

const EMPTY_BUFFER_SHA256_HEX =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

export interface DocumentContentHashDestinationFilter {
  folderId?: string | null;
  collectionId?: string | null;
  projectId?: string | null;
  propertyId?: string | null;
  docSection?: string | null;
  isPersonalVault?: boolean;
  title?: string | null;
}

export async function findActiveDocumentByContentHashInWorkspace(
  supabase: ServerSupabaseClient,
  workspaceId: string,
  contentHash: string | null | undefined,
  options?: {
    excludeDocumentIds?: string[];
    destination?: DocumentContentHashDestinationFilter;
  },
): Promise<{
  id: string;
  objectKey: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  title: string;
} | null> {
  const normalized = contentHash?.trim().toLowerCase();
  if (
    !normalized ||
    !/^[a-f0-9]{64}$/.test(normalized) ||
    normalized === EMPTY_BUFFER_SHA256_HEX
  ) {
    return null;
  }

  const excluded = new Set(options?.excludeDocumentIds ?? []);

  const [{ data: settingsRow }, { data: docs }] = await Promise.all([
    supabase
      .from("workspace_settings")
      .select("settings")
      .eq("workspace_id", workspaceId)
      .maybeSingle<{ settings?: Record<string, unknown> }>(),
    supabase
      .from("document_metadata")
      .select(
        "id, r2_object_key, storage_object_key, file_name, mime_type, file_size_bytes, title, deleted_at, folder_id, collection_id, project_id, property_id, doc_section, is_personal_vault",
      )
      .eq("workspace_id", workspaceId)
      .is("deleted_at", null),
  ]);

  const rawHashes =
    settingsRow?.settings &&
    typeof settingsRow.settings === "object" &&
    !Array.isArray(settingsRow.settings)
      ? (settingsRow.settings as Record<string, unknown>).document_content_hashes
      : null;

  if (!rawHashes || typeof rawHashes !== "object" || Array.isArray(rawHashes)) {
    return null;
  }

  const activeById = new Map(
    (docs ?? []).map((d) => [d.id, d]),
  );

  for (const [docId, hash] of Object.entries(rawHashes as Record<string, unknown>)) {
    if (excluded.has(docId)) continue;
    if (typeof hash === "string" && hash.trim().toLowerCase() === normalized) {
      const match = activeById.get(docId);
      if (match) {
        const dest = options?.destination;
        if (dest) {
          const row = match as Record<string, unknown>;
          const sameFolder = (row.folder_id ?? null) === (dest.folderId ?? null);
          const sameCollection =
            (row.collection_id ?? null) === (dest.collectionId ?? null);
          const sameProject =
            (row.project_id ?? null) === (dest.projectId ?? null);
          const sameProperty =
            (row.property_id ?? null) === (dest.propertyId ?? null);
          const sameSection =
            (row.doc_section ?? null) === (dest.docSection ?? null);
          const sameVault =
            Boolean(row.is_personal_vault) === Boolean(dest.isPersonalVault);
          const sameTitle = dest.title
            ? String(match.title ?? "").trim().toLowerCase() ===
              dest.title.trim().toLowerCase()
            : true;
          if (
            !sameFolder ||
            !sameCollection ||
            !sameProject ||
            !sameProperty ||
            !sameSection ||
            !sameVault ||
            !sameTitle
          ) {
            continue;
          }
        }
        return {
          id: match.id,
          objectKey:
            (match as { storage_object_key?: string | null }).storage_object_key ??
            match.r2_object_key,
          fileName: match.file_name,
          mimeType: match.mime_type,
          fileSizeBytes: match.file_size_bytes,
          title: match.title,
        };
      }
    }
  }

  return null;
}

async function persistWorkspaceSettingsRow(
  supabase: ServerSupabaseClient,
  workspaceId: string,
  nextSettings: Record<string, unknown>,
  rowExists: boolean,
): Promise<void> {
  if (rowExists) {
    await supabase
      .from("workspace_settings")
      .update({ settings: nextSettings })
      .eq("workspace_id", workspaceId);
    return;
  }
  await supabase.from("workspace_settings").insert({
    workspace_id: workspaceId,
    settings: nextSettings,
  });
}

export async function assignDocumentContentHashInSettings(
  supabase: ServerSupabaseClient,
  workspaceId: string,
  documentId: string,
  contentHash: string | null | undefined,
): Promise<void> {
  const normalized = contentHash?.trim().toLowerCase();
  if (
    !normalized ||
    !/^[a-f0-9]{64}$/.test(normalized) ||
    normalized === EMPTY_BUFFER_SHA256_HEX
  ) {
    return;
  }

  const { data: row } = await supabase
    .from("workspace_settings")
    .select("workspace_id, settings")
    .eq("workspace_id", workspaceId)
    .maybeSingle<{ workspace_id?: string; settings?: Record<string, unknown> }>();

  const currentSettings =
    row?.settings && typeof row.settings === "object" ? row.settings : {};
  const rawHashes =
    currentSettings.document_content_hashes &&
    typeof currentSettings.document_content_hashes === "object" &&
    !Array.isArray(currentSettings.document_content_hashes)
      ? { ...(currentSettings.document_content_hashes as Record<string, string>) }
      : {};

  rawHashes[documentId] = normalized;

  await persistWorkspaceSettingsRow(
    supabase,
    workspaceId,
    {
      ...currentSettings,
      document_content_hashes: rawHashes,
    },
    Boolean(row?.workspace_id),
  );
}

export async function removeDocumentContentHashFromSettings(
  supabase: ServerSupabaseClient,
  workspaceId: string,
  documentId: string,
): Promise<void> {
  const { data: row } = await supabase
    .from("workspace_settings")
    .select("workspace_id, settings")
    .eq("workspace_id", workspaceId)
    .maybeSingle<{ workspace_id?: string; settings?: Record<string, unknown> }>();

  if (!row?.workspace_id || !row.settings || typeof row.settings !== "object") {
    return;
  }

  const rawHashes =
    row.settings.document_content_hashes &&
    typeof row.settings.document_content_hashes === "object" &&
    !Array.isArray(row.settings.document_content_hashes)
      ? { ...(row.settings.document_content_hashes as Record<string, string>) }
      : null;

  if (!rawHashes || !(documentId in rawHashes)) {
    return;
  }

  delete rawHashes[documentId];

  await persistWorkspaceSettingsRow(
    supabase,
    workspaceId,
    {
      ...row.settings,
      document_content_hashes: rawHashes,
    },
    true,
  );
}

export async function assignDocumentCustomCategoryInSettings(
  supabase: ServerSupabaseClient,
  workspaceId: string,
  documentId: string,
  customCategoryId: string | null | undefined,
): Promise<void> {
  const { data: row } = await supabase
    .from("workspace_settings")
    .select("workspace_id, settings")
    .eq("workspace_id", workspaceId)
    .maybeSingle<{ workspace_id?: string; settings?: Record<string, unknown> }>();

  const currentSettings =
    row?.settings && typeof row.settings === "object" ? row.settings : {};
  const rawAssignments =
    currentSettings.document_category_assignments &&
    typeof currentSettings.document_category_assignments === "object" &&
    !Array.isArray(currentSettings.document_category_assignments)
      ? { ...(currentSettings.document_category_assignments as Record<string, string>) }
      : {};

  if (customCategoryId && customCategoryId.trim()) {
    rawAssignments[documentId] = customCategoryId.trim();
  } else {
    delete rawAssignments[documentId];
  }

  await persistWorkspaceSettingsRow(
    supabase,
    workspaceId,
    {
      ...currentSettings,
      document_category_assignments: rawAssignments,
    },
    Boolean(row?.workspace_id),
  );
}

function getOptionalServerUploadSigningSecret(): string | null {
  const candidates = [
    process.env.STORAGE_TOKEN_SECRET,
    process.env.R2_SECRET_ACCESS_KEY,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    process.env.CRON_SECRET,
  ];
  for (const val of candidates) {
    const trimmed = val?.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

function computeUploadHmac(encodedPayload: string, secret: string): string {
  const key = crypto
    .createHmac("sha256", "business-os:storage-upload-intent:v2")
    .update(secret)
    .digest();
  return crypto
    .createHmac("sha256", key)
    .update(encodedPayload)
    .digest("base64url");
}

export function signStorageUploadIntentToken(
  payload: StorageUploadIntentPayload,
): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const secret = getOptionalServerUploadSigningSecret();
  if (secret) {
    return `hmac.${encoded}.${computeUploadHmac(encoded, secret)}`;
  }
  return `session.${encoded}`;
}

export function verifyStorageUploadIntentToken(
  token: string,
  expectedUserId: string,
): { ok: true; payload: StorageUploadIntentPayload } | { ok: false; error: string } {
  try {
    const parts = token.split(".");
    const secret = getOptionalServerUploadSigningSecret();

    let encoded: string | undefined;
    if (parts[0] === "hmac" && parts.length === 3) {
      if (!secret) {
        return {
          ok: false,
          error: "Server upload signing configuration changed. Please retry.",
        };
      }
      const sigBuf = Buffer.from(parts[2] ?? "", "utf8");
      const expectedBuf = Buffer.from(
        computeUploadHmac(parts[1] ?? "", secret),
        "utf8",
      );
      if (
        sigBuf.length !== expectedBuf.length ||
        !crypto.timingSafeEqual(sigBuf, expectedBuf)
      ) {
        return { ok: false, error: "Upload authorization signature is invalid." };
      }
      encoded = parts[1];
    } else if (parts[0] === "session" && parts.length === 2) {
      // Session-bound tokens are strictly limited to authenticated Supabase uploads
      // verified afterwards by RLS object ownership, canonical key check & magic bytes.
      encoded = parts[1];
    } else if (parts.length === 2 && secret) {
      const sigBuf = Buffer.from(parts[1] ?? "", "utf8");
      const expectedBuf = Buffer.from(
        computeUploadHmac(parts[0] ?? "", secret),
        "utf8",
      );
      if (
        sigBuf.length !== expectedBuf.length ||
        !crypto.timingSafeEqual(sigBuf, expectedBuf)
      ) {
        return { ok: false, error: "Upload authorization signature is invalid." };
      }
      encoded = parts[0];
    } else {
      return { ok: false, error: "Malformed upload authorization token." };
    }

    if (!encoded) {
      return { ok: false, error: "Upload token payload is missing." };
    }

    const payload = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as StorageUploadIntentPayload;

    if (!payload || typeof payload !== "object") {
      return { ok: false, error: "Upload token payload is empty." };
    }

    if (payload.userId !== expectedUserId) {
      return { ok: false, error: "Upload token belongs to a different user." };
    }

    if (typeof payload.exp !== "number" || Date.now() > payload.exp) {
      return {
        ok: false,
        error: "Upload authorization token has expired. Please retry.",
      };
    }

    if (
      payload.provider !== "supabase" &&
      payload.provider !== "r2"
    ) {
      return { ok: false, error: "Unsupported upload storage provider." };
    }

    if (parts[0] === "session" && payload.provider !== "supabase") {
      return {
        ok: false,
        error: "Cloudflare R2 upload intents require an HMAC-signed server token.",
      };
    }

    return { ok: true, payload };
  } catch {
    return { ok: false, error: "Unable to verify upload authorization token." };
  }
}

export async function verifyActiveUserAndWorkspaceForStorage(
  supabase: ServerSupabaseClient,
  userId: string,
  workspaceId: string,
): Promise<
  | { ok: true }
  | { ok: false; status: 403 | 500; error: string }
> {
  const { data: profile, error: profErr } = await supabase
    .from("profiles")
    .select("account_status")
    .eq("id", userId)
    .maybeSingle();

  if (profErr && !isMissingColumnError(profErr)) {
    return {
      ok: false,
      status: 500,
      error: "Unable to verify account status.",
    };
  }

  if (
    profile &&
    (profile as { account_status?: string }).account_status === "suspended"
  ) {
    return {
      ok: false,
      status: 403,
      error: "Your account is currently suspended.",
    };
  }

  const wsQuery = await supabase
    .from("workspaces")
    .select("id, status")
    .eq("id", workspaceId)
    .maybeSingle();

  let workspaceExists = Boolean(wsQuery.data);
  let workspaceStatus =
    (wsQuery.data as { status?: string } | null)?.status ?? "active";

  if (wsQuery.error && isMissingColumnError(wsQuery.error)) {
    const fallback = await supabase
      .from("workspaces")
      .select("id")
      .eq("id", workspaceId)
      .maybeSingle();
    workspaceExists = Boolean(fallback.data);
    workspaceStatus = "active";
  } else if (wsQuery.error) {
    return {
      ok: false,
      status: 403,
      error: "Not authorized for the selected workspace.",
    };
  }

  if (!workspaceExists) {
    return {
      ok: false,
      status: 403,
      error: "Not authorized for the selected workspace.",
    };
  }

  if (workspaceStatus === "suspended") {
    return {
      ok: false,
      status: 403,
      error: "This workspace is currently suspended by platform administration.",
    };
  }

  return { ok: true };
}

export interface AuthorizedDocumentRecord {
  id: string;
  workspaceId: string;
  storageProvider: StorageProviderId;
  objectKey: string;
  mimeType: string;
  fileName: string;
}

export async function fetchAuthorizedDocumentForRead(
  supabase: ServerSupabaseClient,
  userId: string,
  documentId: string,
): Promise<
  | { ok: true; document: AuthorizedDocumentRecord }
  | { ok: false; status: 403 | 404 | 500; error: string }
> {
  let storageColumnsPresent = true;
  let { data: doc, error } = await supabase
    .from("document_metadata")
    .select(
      "id, workspace_id, storage_provider, storage_object_key, r2_object_key, mime_type, file_name",
    )
    .eq("id", documentId)
    .is("deleted_at", null)
    .maybeSingle();

  if (error && isMissingColumnError(error)) {
    storageColumnsPresent = false;
    const legacy = await supabase
      .from("document_metadata")
      .select("id, workspace_id, r2_object_key, mime_type, file_name")
      .eq("id", documentId)
      .is("deleted_at", null)
      .maybeSingle();

    if (legacy.error && isMissingColumnError(legacy.error)) {
      const pre010 = await supabase
        .from("document_metadata")
        .select("id, workspace_id, r2_object_key, mime_type, file_name")
        .eq("id", documentId)
        .maybeSingle();
      doc = pre010.data
        ? {
            ...pre010.data,
            storage_provider: "r2",
            storage_object_key: pre010.data.r2_object_key,
          }
        : null;
      error = pre010.error;
    } else {
      doc = legacy.data
        ? {
            ...legacy.data,
            storage_provider: "r2",
            storage_object_key: legacy.data.r2_object_key,
          }
        : null;
      error = legacy.error;
    }
  }

  if (error || !doc) {
    return { ok: false, status: 404, error: "Document not found." };
  }

  const wsCheck = await verifyActiveUserAndWorkspaceForStorage(
    supabase,
    userId,
    doc.workspace_id,
  );
  if (!wsCheck.ok) {
    return wsCheck;
  }

  const objectKey =
    (storageColumnsPresent ? doc.storage_object_key : null) ?? doc.r2_object_key;
  const provider: StorageProviderId =
    storageColumnsPresent && doc.storage_provider === "supabase"
      ? "supabase"
      : "r2";

  if (!isValidWorkspaceObjectKey(objectKey, doc.workspace_id)) {
    return {
      ok: false,
      status: 403,
      error: "Invalid document storage key.",
    };
  }

  return {
    ok: true,
    document: {
      id: doc.id,
      workspaceId: doc.workspace_id,
      storageProvider: provider,
      objectKey,
      mimeType: doc.mime_type,
      fileName: doc.file_name,
    },
  };
}

export async function putStorageObject(
  supabase: ServerSupabaseClient,
  params: {
    provider?: StorageProviderId;
    objectKey: string;
    body: Uint8Array;
    contentType: string;
    contentLength: number;
  },
): Promise<
  { ok: true; provider: StorageProviderId } | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  const provider = params.provider ?? getActiveStorageProvider();

  if (provider === "r2") {
    const res = await putR2Object({
      objectKey: params.objectKey,
      body: params.body,
      contentType: params.contentType,
      contentLength: params.contentLength,
    });
    return res.ok ? { ok: true, provider: "r2" } : res;
  }

  const bucketId = resolveSupabaseStorageBucket(process.env);
  const storageClient = await resolveSupabaseStorageClientForObjectKey(
    supabase,
    params.objectKey,
  );
  const res = await putSupabaseObjectWithClient({
    storageClient,
    bucketId,
    objectKey: params.objectKey,
    body: params.body,
    contentType: params.contentType,
  });
  return res.ok ? { ok: true, provider: "supabase" } : res;
}

export async function createStorageSignedUpload(
  supabase: ServerSupabaseClient,
  params: {
    objectKey: string;
    contentType: string;
    contentLength: number;
    expiresSeconds?: number;
  },
): Promise<
  | {
      ok: true;
      provider: StorageProviderId;
      uploadMode: "supabase_signed_upload" | "r2_presigned_put";
      uploadUrl: string;
      signedToken?: string;
      objectPath?: string;
      bucketId?: string;
    }
  | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  const provider = getActiveStorageProvider();

  if (provider === "r2") {
    if (!isR2Configured()) {
      return {
        ok: false,
        code: "NOT_CONFIGURED",
        error: "Cloudflare R2 storage credentials are not configured.",
        httpStatus: 503,
      };
    }
    const uploadUrl = await createR2PresignedUrl({
      method: "PUT",
      objectKey: params.objectKey,
      expiresSeconds: params.expiresSeconds ?? 120,
      contentType: params.contentType,
      contentLength: params.contentLength,
    });
    return {
      ok: true,
      provider: "r2",
      uploadMode: "r2_presigned_put",
      uploadUrl,
    };
  }

  const bucketId = resolveSupabaseStorageBucket(process.env);
  const storageClient = await resolveSupabaseStorageClientForObjectKey(
    supabase,
    params.objectKey,
  );
  const res = await createSupabaseSignedUploadWithClient({
    storageClient,
    bucketId,
    objectKey: params.objectKey,
  });
  if (!res.ok) return res;

  return {
    ok: true,
    provider: "supabase",
    uploadMode: "supabase_signed_upload",
    uploadUrl: res.signedUrl,
    signedToken: res.token,
    objectPath: res.path,
    bucketId,
  };
}

export async function headStorageObject(
  supabase: ServerSupabaseClient,
  provider: StorageProviderId,
  objectKey: string,
): Promise<
  | { ok: true; contentLength: number; contentType: string | null }
  | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  if (provider === "r2") {
    if (!isR2Configured()) {
      return {
        ok: false,
        code: "NOT_CONFIGURED",
        error: "Legacy Cloudflare R2 storage is not configured on this server.",
        httpStatus: 503,
      };
    }
    return headR2Object(objectKey);
  }

  const bucketId = resolveSupabaseStorageBucket(process.env);
  const storageClient = await resolveSupabaseStorageClientForObjectKey(
    supabase,
    objectKey,
  );
  return headSupabaseObjectWithClient({
    storageClient,
    bucketId,
    objectKey,
  });
}

export async function getStorageObjectHeaderBytes(
  supabase: ServerSupabaseClient,
  provider: StorageProviderId,
  objectKey: string,
  maxBytes = 64,
): Promise<
  | { ok: true; bytes: Uint8Array }
  | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  if (provider === "r2") {
    if (!isR2Configured()) {
      return {
        ok: false,
        code: "NOT_CONFIGURED",
        error: "Cloudflare R2 storage is not configured on this server.",
        httpStatus: 503,
      };
    }
    return getR2ObjectHeaderBytes(objectKey, maxBytes);
  }

  const bucketId = resolveSupabaseStorageBucket(process.env);
  const storageClient = await resolveSupabaseStorageClientForObjectKey(
    supabase,
    objectKey,
  );
  const res = await getSupabaseObjectHeaderBytesWithClient({
    storageClient,
    bucketId,
    objectKey,
    maxBytes,
  });
  return res.ok ? { ok: true, bytes: res.bytes } : res;
}

export async function getStorageObjectStream(
  supabase: ServerSupabaseClient,
  provider: StorageProviderId,
  objectKey: string,
): Promise<
  | {
      ok: true;
      stream: ReadableStream<Uint8Array> | Uint8Array;
      contentLength: number | null;
      contentType: string | null;
    }
  | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  if (provider === "r2") {
    if (!isR2Configured()) {
      return {
        ok: false,
        code: "NOT_CONFIGURED",
        error: "Legacy Cloudflare R2 storage is not configured on this server.",
        httpStatus: 503,
      };
    }
    return getR2ObjectStream(objectKey);
  }

  const bucketId = resolveSupabaseStorageBucket(process.env);
  const storageClient = await resolveSupabaseStorageClientForObjectKey(
    supabase,
    objectKey,
  );
  return getSupabaseObjectStreamWithClient({
    storageClient,
    bucketId,
    objectKey,
  });
}

export async function createStorageSignedDownloadUrl(
  supabase: ServerSupabaseClient,
  params: {
    provider: StorageProviderId;
    objectKey: string;
    contentType: string;
    contentDisposition: string;
    downloadFileName?: string;
    expiresSeconds?: number;
  },
): Promise<
  | { ok: true; signedUrl: string }
  | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  if (params.provider === "r2") {
    if (!isR2Configured()) {
      return {
        ok: false,
        code: "NOT_CONFIGURED",
        error: "Legacy Cloudflare R2 storage is not configured on this server.",
        httpStatus: 503,
      };
    }
    const url = await createR2PresignedUrl({
      method: "GET",
      objectKey: params.objectKey,
      expiresSeconds: params.expiresSeconds ?? 60,
      contentType: params.contentType,
      contentDisposition: params.contentDisposition,
    });
    return { ok: true, signedUrl: url };
  }

  const bucketId = resolveSupabaseStorageBucket(process.env);
  const storageClient = await resolveSupabaseStorageClientForObjectKey(
    supabase,
    params.objectKey,
  );
  return createSupabaseSignedDownloadWithClient({
    storageClient,
    bucketId,
    objectKey: params.objectKey,
    expiresSeconds: params.expiresSeconds ?? 60,
    downloadFileName: params.downloadFileName,
  });
}

export async function deleteStorageObject(
  supabase: ServerSupabaseClient,
  provider: StorageProviderId,
  objectKey: string,
): Promise<
  | { ok: true; alreadyAbsent: boolean }
  | { ok: false; code: R2ErrorCode; error: string; httpStatus: number }
> {
  if (provider === "r2") {
    if (!isR2Configured()) {
      return {
        ok: false,
        code: "NOT_CONFIGURED",
        error: "Cloudflare R2 storage is not configured on this server.",
        httpStatus: 503,
      };
    }
    return deleteR2Object(objectKey);
  }

  const bucketId = resolveSupabaseStorageBucket(process.env);
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const publicCfg = getSupabasePublicConfig();

  if (serviceRoleKey && publicCfg) {
    const adminClient = createClient(publicCfg.url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    return deleteSupabaseObjectWithClient({
      storageClient: adminClient.storage as unknown as SupabaseStorageClientLike,
      bucketId,
      objectKey,
      allowEmptyDataAsAbsent: true,
    });
  }

  return deleteSupabaseObjectWithClient({
    storageClient: asSupabaseStorageClient(supabase),
    bucketId,
    objectKey,
    allowEmptyDataAsAbsent: false,
  });
}

export async function insertDocumentMetadataWithStorageRollback(
  supabase: ServerSupabaseClient,
  params: {
    userId: string;
    workspaceId: string;
    storageProvider: StorageProviderId;
    category: DocumentCategory;
    title: string;
    fileName: string;
    mimeType: string;
    fileSizeBytes: number;
    objectKey: string;
    personId?: string | null;
    transactionId?: string | null;
    projectId?: string | null;
    propertyId?: string | null;
    leadId?: string | null;
    projectFolderId?: string | null;
    folderId?: string | null;
    collectionId?: string | null;
    docSection?: string | null;
    isPersonalVault?: boolean;
  },
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const basePayload = {
    workspace_id: params.workspaceId,
    category: params.category,
    title: params.title,
    file_name: params.fileName,
    mime_type: params.mimeType,
    file_size_bytes: params.fileSizeBytes,
    r2_object_key: params.objectKey,
    person_id: params.personId ?? null,
    transaction_id: params.transactionId ?? null,
    project_id: params.projectId ?? null,
    uploaded_by: params.userId,
  };

  let { data, error } = await supabase
    .from("document_metadata")
    .insert({
      ...basePayload,
      storage_provider: params.storageProvider,
      storage_object_key: params.objectKey,
      ...(params.propertyId !== undefined ? { property_id: params.propertyId } : {}),
      ...(params.leadId !== undefined ? { lead_id: params.leadId } : {}),
      ...(params.projectFolderId !== undefined
        ? { project_folder_id: params.projectFolderId }
        : {}),
      ...(params.folderId !== undefined ? { folder_id: params.folderId } : {}),
      ...(params.collectionId !== undefined
        ? { collection_id: params.collectionId }
        : {}),
      ...(params.docSection !== undefined ? { doc_section: params.docSection } : {}),
      ...(params.isPersonalVault !== undefined
        ? { is_personal_vault: params.isPersonalVault }
        : {}),
    })
    .select("id")
    .single();

  if (error && isMissingColumnError(error)) {
    ({ data, error } = await supabase
      .from("document_metadata")
      .insert({
        ...basePayload,
        storage_provider: params.storageProvider,
        storage_object_key: params.objectKey,
      })
      .select("id")
      .single());
  }

  if (error && isMissingColumnError(error)) {
    ({ data, error } = await supabase
      .from("document_metadata")
      .insert(basePayload)
      .select("id")
      .single());
  }

  if (error || !data) {
    // Compensating rollback so storage never accumulates orphaned files on DB failure
    if (isProviderAvailable(params.storageProvider)) {
      await deleteStorageObject(supabase, params.storageProvider, params.objectKey);
    }
    return {
      ok: false,
      error:
        error?.message ||
        "Database rejected document metadata; temporary upload has been rolled back.",
    };
  }

  return { ok: true, id: data.id };
}

export async function cleanupStorageObjectAfterPermanentDelete(
  supabase: ServerSupabaseClient,
  params: {
    workspaceId: string;
    documentId: string;
    storageProvider: StorageProviderId;
    objectKey: string;
    requestedBy: string;
  },
): Promise<{
  purgedFromStorage: boolean;
  cleanupQueued: boolean;
  storageWarning: string | null;
}> {
  if (!isValidWorkspaceObjectKey(params.objectKey, params.workspaceId)) {
    return {
      purgedFromStorage: false,
      cleanupQueued: false,
      storageWarning: "Skipped invalid object key outside workspace scope.",
    };
  }

  let deleteErrorReason: string | null = null;

  if (!isProviderAvailable(params.storageProvider)) {
    deleteErrorReason = `${getStorageProviderLabel(params.storageProvider)} is not configured on this server.`;
  } else {
    const deleteRes = await deleteStorageObject(
      supabase,
      params.storageProvider,
      params.objectKey,
    );
    if (deleteRes.ok) {
      return {
        purgedFromStorage: true,
        cleanupQueued: false,
        storageWarning: null,
      };
    }
    deleteErrorReason = deleteRes.error;
  }

  // Persist pending cleanup state so failed object deletion is NEVER silently lost
  let queued = false;
  const safeReason = sanitizeStorageErrorMessage(deleteErrorReason);

  const queueBasePayload = {
    workspace_id: params.workspaceId,
    document_id: params.documentId,
    r2_object_key: params.objectKey,
    status: "pending" as const,
    attempt_count: 1,
    last_error: safeReason,
    requested_by: params.requestedBy,
  };

  let { error: queueErr } = await supabase
    .from("r2_cleanup_queue")
    .upsert(
      {
        ...queueBasePayload,
        storage_provider: params.storageProvider,
      },
      { onConflict: "document_id" },
    );

  if (queueErr && isMissingColumnError(queueErr)) {
    ({ error: queueErr } = await supabase
      .from("r2_cleanup_queue")
      .upsert(queueBasePayload, { onConflict: "document_id" }));
  }

  if (!queueErr) {
    queued = true;
  } else if (isMissingRelationOrFunctionError(queueErr) || queueErr) {
    await supabase.from("audit_logs").insert({
      workspace_id: params.workspaceId,
      actor_user_id: params.requestedBy,
      action: "document_metadata.storage_cleanup_pending",
      entity_type: "document_metadata",
      entity_id: params.documentId,
      metadata: {
        cleanup_status: "pending",
        storage_provider: params.storageProvider,
        error_summary: safeReason,
      },
    });
  }

  return {
    purgedFromStorage: false,
    cleanupQueued: queued,
    storageWarning: safeReason,
  };
}

