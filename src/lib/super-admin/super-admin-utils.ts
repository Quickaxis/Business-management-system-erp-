import type {
  StorageHealthState,
  StorageProviderId,
} from "../storage/provider-config.ts";

export type PlatformAdminRole = "super_admin";
export type PlatformAdminStatus = "active" | "revoked";
export type PlatformOperationalStatus = "active" | "suspended";
export type PlatformUserAccountStatus =
  | PlatformOperationalStatus
  | "missing_profile";
export type PlatformAuditTargetType =
  | "workspace"
  | "user"
  | "platform_admin"
  | "system";

export interface PlatformOverviewSeriesPoint {
  day: string;
  count: number;
}

export interface PlatformOverviewMetrics {
  totalUsers: number;
  activeUsers: number;
  suspendedUsers: number;
  totalWorkspaces: number;
  activeWorkspaces: number;
  suspendedWorkspaces: number;
  companyWorkspaces: number;
  personalWorkspaces: number;
  totalMemberships: number;
  activePlatformAdmins: number;
  userSignupsSeries: PlatformOverviewSeriesPoint[];
  workspaceCreationsSeries: PlatformOverviewSeriesPoint[];
}

export type SystemHealthState = "healthy" | "warning" | "error" | "not_configured";

export interface PlatformWorkspaceDirectoryItem {
  id: string;
  name: string;
  type: "company" | "personal";
  businessType: string | null;
  status: PlatformOperationalStatus;
  suspendedAt: string | null;
  suspendedReason: string | null;
  ownerUserId: string;
  ownerName: string;
  ownerEmail: string;
  memberCount: number;
  totalMemberCount?: number;
  activeMemberCount?: number;
  documentCount: number | null;
  storageBytes: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformWorkspaceDetail extends PlatformWorkspaceDirectoryItem {
  totalMemberCount: number;
  activeMemberCount: number;
  invitedMemberCount: number;
  suspendedMemberCount: number;
}

export interface PlatformWorkspaceMemberItem {
  id: string;
  userId: string;
  fullName: string;
  email: string;
  role: string;
  memberStatus: string;
  accountStatus: PlatformUserAccountStatus;
  joinedAt: string;
}

export interface PlatformPaginatedResult<T> {
  items: T[];
  totalCount: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

export interface PlatformUserMembershipSummary {
  workspaceId: string;
  workspaceName: string;
  workspaceType: "company" | "personal";
  workspaceStatus: PlatformOperationalStatus;
  role: string;
  memberStatus: string;
  joinedAt?: string;
}

export interface PlatformUserDirectoryItem {
  userId: string;
  email: string;
  fullName: string;
  accountStatus: PlatformUserAccountStatus;
  statusReason: string | null;
  statusUpdatedAt: string | null;
  isPlatformAdmin: boolean;
  createdAt: string;
  lastSignInAt: string | null;
  memberships: PlatformUserMembershipSummary[];
}

export interface PlatformUserDetail extends PlatformUserDirectoryItem {
  emailConfirmedAt: string | null;
}

export interface PlatformAdminRecord {
  userId: string;
  email: string;
  fullName: string;
  role: PlatformAdminRole;
  status: PlatformAdminStatus;
  grantReason: string | null;
  revokeReason: string | null;
  grantedByName: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface PlatformAuditLogRecord {
  id: string;
  actorUserId: string | null;
  actorName: string;
  action: string;
  targetType: PlatformAuditTargetType;
  targetId: string | null;
  targetLabel: string;
  reason: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface PlatformSystemHealthSnapshot {
  dbConnected: boolean;
  dbLatencyMs: number | null;
  pgVersion: string | null;
  dbSizeBytes: number | null;
  latestMigration: string | null;
  appliedMigrationsCount: number | null;
  recurringDueBacklog: number | null;
  recurringLastRunAt: string | null;
  unreadNotificationsBacklog: number | null;
  pendingApprovalsBacklog: number | null;
  platformAuditEventsCount: number;
  storageProvider: StorageProviderId;
  storageProviderLabel: string;
  storageBucketId: string | null;
  storageConfigured: boolean;
  storageStatus: StorageHealthState;
  storageBucketReachable: boolean;
  storageUploadDownloadAvailable: boolean;
  storageLatencyMs: number | null;
  storageLastVerifiedAt: string | null;
  storageErrorMessage: string | null;
  storageMissingEnvVars: string[];
  storagePendingCleanupsCount: number | null;
  cronSecretConfigured: boolean;
  serviceRoleConfigured: boolean;
  serviceRoleStatus?: SystemHealthState;
  siteUrlConfigured: boolean;
  nodeVersion: string;
  uptimeSeconds: number;
  checkedAt: string;
}

const SENSITIVE_PLATFORM_KEYS = new Set([
  "amount",
  "total_amount",
  "balance",
  "password",
  "encrypted_password",
  "token",
  "access_token",
  "refresh_token",
  "secret",
  "service_role_key",
  "r2_object_key",
  "notes",
  "purpose",
  "upi_id",
  "transactions",
  "budgets",
  "documents",
]);

/**
 * Verifies authoritative platform admin identity independently of workspace ownership or role.
 * Workspace owners/admins without an active platform_admins record are strictly rejected.
 */
export function evaluatePlatformSuperAdminAccess({
  authenticatedUserId,
  platformAdminRecord,
  profileAccountStatus = "active",
}: {
  authenticatedUserId: string | null | undefined;
  platformAdminRecord: {
    userId: string;
    role: string;
    status: string;
  } | null;
  profileAccountStatus?: string | null;
}): { allowed: boolean; reason?: string } {
  if (!authenticatedUserId) {
    return { allowed: false, reason: "Authentication required." };
  }
  if (!platformAdminRecord) {
    return {
      allowed: false,
      reason: "Platform Super Admin privileges required. Workspace ownership does not grant platform access.",
    };
  }
  if (platformAdminRecord.userId !== authenticatedUserId) {
    return { allowed: false, reason: "Platform administrator identity mismatch." };
  }
  if (
    platformAdminRecord.role !== "super_admin" ||
    platformAdminRecord.status !== "active"
  ) {
    return {
      allowed: false,
      reason: "Platform Super Admin role is revoked or inactive.",
    };
  }
  if (profileAccountStatus === "suspended") {
    return {
      allowed: false,
      reason: "Suspended accounts cannot access platform administration.",
    };
  }
  return { allowed: true };
}

/**
 * Prevents accidental removal or revocation of the last active Platform Super Admin.
 */
export function evaluatePlatformAdminRevocation({
  activeSuperAdminIds,
  targetUserId,
  reason,
}: {
  activeSuperAdminIds: readonly string[];
  targetUserId: string;
  reason?: string | null;
}): { allowed: boolean; reason?: string } {
  if (!reason || reason.trim().length < 3) {
    return {
      allowed: false,
      reason: "Please provide a revocation reason (minimum 3 characters).",
    };
  }
  if (!activeSuperAdminIds.includes(targetUserId)) {
    return {
      allowed: false,
      reason: "Target user is not an active Platform Super Admin.",
    };
  }
  const remaining = activeSuperAdminIds.filter((id) => id !== targetUserId);
  if (remaining.length < 1) {
    return {
      allowed: false,
      reason: "Last-admin protection: cannot revoke the final active Platform Super Admin.",
    };
  }
  return { allowed: true };
}

/**
 * Validates safety constraints before suspending/reactivating a registered user.
 */
export function evaluatePlatformUserStatusChange({
  actorUserId,
  targetUserId,
  targetIsActivePlatformAdmin,
  nextStatus,
  reason,
}: {
  actorUserId: string;
  targetUserId: string;
  targetIsActivePlatformAdmin: boolean;
  nextStatus: PlatformOperationalStatus;
  reason?: string | null;
}): { allowed: boolean; reason?: string } {
  if (!reason || reason.trim().length < 3) {
    return {
      allowed: false,
      reason: "Please provide a clear administrative reason (minimum 3 characters).",
    };
  }
  if (actorUserId === targetUserId) {
    return {
      allowed: false,
      reason: "Self-protection rule: you cannot suspend or modify your own account status.",
    };
  }
  if (nextStatus === "suspended" && targetIsActivePlatformAdmin) {
    return {
      allowed: false,
      reason: "Revoke Platform Super Admin privileges before suspending this account.",
    };
  }
  return { allowed: true };
}

/**
 * Strips any accidental financial fields, credentials, or tenant content before displaying/logging metadata.
 */
export function sanitizePlatformAuditMetadata(
  raw: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!raw || typeof raw !== "object") return {};
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (SENSITIVE_PLATFORM_KEYS.has(k.toLowerCase())) continue;
    clean[k] = v;
  }
  return clean;
}

export const PLATFORM_AUDIT_ACTION_LABELS: Record<string, string> = {
  "platform_admin.bootstrapped": "First Super Admin Bootstrapped",
  "platform_admin.granted": "Granted Super Admin",
  "platform_admin.reactivated": "Reactivated Super Admin",
  "platform_admin.revoked": "Revoked Super Admin",
  "workspace.suspended": "Suspended Workspace",
  "workspace.reactivated": "Reactivated Workspace",
  "workspace.ownership_transferred": "Transferred Workspace Ownership",
  "workspace.ownership_transfer_rolled_back":
    "Rolled Back Workspace Ownership",
  "user.suspended": "Suspended User Account",
  "user.reactivated": "Reactivated User Account",
  user_permanent_delete_initiated: "Initiated Permanent User Deletion",
  user_permanent_delete_completed: "Permanently Deleted User Account",
  user_permanent_delete_failed: "Failed Permanent User Deletion",
};

/**
 * Returns a redacted, fail-closed health snapshot containing zero storage,
 * environment, or runtime details for unauthorized callers.
 */
export function createRedactedPlatformSystemHealthSnapshot(
  checkedAt = new Date().toISOString(),
): PlatformSystemHealthSnapshot {
  return {
    dbConnected: false,
    dbLatencyMs: null,
    pgVersion: null,
    dbSizeBytes: null,
    latestMigration: null,
    appliedMigrationsCount: null,
    recurringDueBacklog: null,
    recurringLastRunAt: null,
    unreadNotificationsBacklog: null,
    pendingApprovalsBacklog: null,
    platformAuditEventsCount: 0,
    storageProvider: "supabase",
    storageProviderLabel: "Restricted",
    storageBucketId: null,
    storageConfigured: false,
    storageStatus: "not_configured",
    storageBucketReachable: false,
    storageUploadDownloadAvailable: false,
    storageLatencyMs: null,
    storageLastVerifiedAt: null,
    storageErrorMessage: null,
    storageMissingEnvVars: [],
    storagePendingCleanupsCount: null,
    cronSecretConfigured: false,
    serviceRoleConfigured: false,
    siteUrlConfigured: false,
    nodeVersion: "",
    uptimeSeconds: 0,
    checkedAt,
  };
}

export interface PlatformHealthAuthCheckResult {
  authorized: boolean;
  schemaPending: boolean;
  reason?: string;
}

/**
 * Enforces fail-closed Platform Super Admin authorization BEFORE invoking any
 * storage health probe or database telemetry query.
 */
export async function executeAuthorizedPlatformHealthCheck({
  authorize,
  loadAuthorizedSnapshot,
}: {
  authorize: () => Promise<PlatformHealthAuthCheckResult>;
  loadAuthorizedSnapshot: () => Promise<{
    health: PlatformSystemHealthSnapshot;
    schemaPending: boolean;
    errorMessage?: string;
  }>;
}): Promise<{
  health: PlatformSystemHealthSnapshot;
  schemaPending: boolean;
  errorMessage?: string;
}> {
  let authCtx: PlatformHealthAuthCheckResult;
  try {
    authCtx = await authorize();
  } catch {
    return {
      schemaPending: false,
      errorMessage: "Platform authorization verification failed.",
      health: createRedactedPlatformSystemHealthSnapshot(),
    };
  }

  if (!authCtx.authorized) {
    return {
      schemaPending: authCtx.schemaPending,
      errorMessage: authCtx.reason ?? "Platform Super Admin access required.",
      health: createRedactedPlatformSystemHealthSnapshot(),
    };
  }

  return loadAuthorizedSnapshot();
}

export const PLATFORM_DEFAULT_PAGE_SIZE = 25;
export const PLATFORM_MAX_PAGE_SIZE = 100;
export const PLATFORM_MAX_PAGE = 2_147_483_647;

/**
 * Normalizes and clamps server-side pagination arguments so invalid/negative
 * or oversized page requests cannot trigger unbounded queries or int4 overflows.
 */
export function normalizePlatformPagination({
  page,
  pageSize,
  defaultPageSize = PLATFORM_DEFAULT_PAGE_SIZE,
  maxPageSize = PLATFORM_MAX_PAGE_SIZE,
}: {
  page?: number | string | null;
  pageSize?: number | string | null;
  defaultPageSize?: number;
  maxPageSize?: number;
}): { page: number; pageSize: number } {
  const parsedPage =
    typeof page === "number" ? page : Number.parseInt(String(page ?? "1"), 10);
  const parsedSize =
    typeof pageSize === "number"
      ? pageSize
      : Number.parseInt(String(pageSize ?? String(defaultPageSize)), 10);

  const safePage =
    Number.isFinite(parsedPage) && parsedPage >= 1
      ? Math.min(Math.floor(parsedPage), PLATFORM_MAX_PAGE)
      : 1;
  const safeSize =
    Number.isFinite(parsedSize) && parsedSize >= 1
      ? Math.min(Math.floor(parsedSize), maxPageSize)
      : defaultPageSize;

  return { page: safePage, pageSize: safeSize };
}

export function sanitizePlatformSearchTerm(
  raw: string | null | undefined,
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().slice(0, 80);
  return trimmed.length > 0 ? trimmed : null;
}

export function formatPlatformStorageBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) {
    return "Unavailable";
  }
  if (bytes === 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * Monotonic request-ID guard preventing stale async responses from overwriting
 * newer selections or closed modal state.
 */
export function createLatestRequestGuard() {
  let latestId = 0;
  return {
    next(): number {
      latestId += 1;
      return latestId;
    },
    invalidate(): void {
      latestId += 1;
    },
    isCurrent(requestId: number): boolean {
      return requestId === latestId;
    },
  };
}

export interface SuperAdminSectionErrors {
  metrics: string | null;
  workspaces: string | null;
  users: string | null;
  admins: string | null;
  auditLogs: string | null;
  health: string | null;
}

export function createEmptySuperAdminSectionErrors(): SuperAdminSectionErrors {
  return {
    metrics: null,
    workspaces: null,
    users: null,
    admins: null,
    auditLogs: null,
    health: null,
  };
}

/**
 * Reconciles active Platform Super Admin count from the verified platform_admins
 * directory when available, avoiding stale or zeroed fallback counts.
 */
export function reconcileActivePlatformAdminCount(params: {
  metricsCount: number | null;
  admins: readonly PlatformAdminRecord[];
  adminsError: string | null;
}): number | null {
  if (!params.adminsError) {
    return params.admins.filter(
      (a) => a.status === "active" && a.role === "super_admin",
    ).length;
  }
  return params.metricsCount;
}

export const SUPPORT_WORKSPACE_COOKIE_NAME = "business_os_support_workspace";
export const SUPPORT_TOKEN_COOKIE_NAME = "business_os_support_token";
export const SUPPORT_TOKEN_HEADER_NAME = "x-platform-support-token";

/**
 * Evaluates whether a requested support workspace cookie may be activated.
 * Only an authenticated, active Platform Super Admin may enter support mode;
 * regular customers always fall back to their own RLS-scoped workspaces.
 */
export function resolvePlatformSupportContext(params: {
  isPlatformSuperAdmin: boolean;
  supportWorkspaceId: string | null | undefined;
  userWorkspaceIds: readonly string[];
}): {
  isSupportMode: boolean;
  supportWorkspaceId: string | null;
  supportModeReadOnly: boolean;
} {
  const target = params.supportWorkspaceId?.trim() || null;
  if (!params.isPlatformSuperAdmin || !target) {
    return {
      isSupportMode: false,
      supportWorkspaceId: null,
      supportModeReadOnly: false,
    };
  }
  const isMember = params.userWorkspaceIds.includes(target);
  return {
    isSupportMode: true,
    supportWorkspaceId: target,
    supportModeReadOnly: !isMember,
  };
}

/**
 * Blocks any tenant-data write operation while read-only Platform Support Mode
 * is active, returning an explicit denial reason for Server Actions & APIs.
 */
export function evaluateSupportModeMutationAllowed(params: {
  isSupportMode: boolean;
  supportModeReadOnly: boolean;
}): { allowed: boolean; reason?: string } {
  if (params.isSupportMode && params.supportModeReadOnly) {
    return {
      allowed: false,
      reason:
        "Read-only Platform Support Mode is active. Exit support mode or return to Platform Control before modifying tenant data.",
    };
  }
  return { allowed: true };
}


export interface WorkspaceMemberRpcItem {
  id: string;
  userId: string;
  email: string;
  role: string;
  memberStatus: string;
}

/**
 * Parses the JSONB payload returned by `platform_list_workspace_members`
 * (`{ items, total_count, page, page_size, has_more }`) where each item
 * carries `member_status` rather than `status`.
 */
export function parseWorkspaceMembersRpcPayload(payload: unknown): {
  items: WorkspaceMemberRpcItem[];
  totalCount: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
} {
  const obj =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  const rawItems = Array.isArray(obj.items)
    ? (obj.items as Record<string, unknown>[])
    : [];

  const items: WorkspaceMemberRpcItem[] = rawItems.map((m) => ({
    id: String(m.id ?? ""),
    userId: String(m.user_id ?? ""),
    email: String(m.email ?? ""),
    role: String(m.role ?? "member"),
    memberStatus: String(m.member_status ?? ""),
  }));

  const page = typeof obj.page === "number" ? obj.page : 1;
  const pageSize = typeof obj.page_size === "number" ? obj.page_size : 25;
  const totalCount =
    typeof obj.total_count === "number" ? obj.total_count : items.length;
  const hasMore =
    typeof obj.has_more === "boolean"
      ? obj.has_more
      : page * pageSize < totalCount;

  return { items, totalCount, page, pageSize, hasMore };
}

/**
 * Paginates `platform_list_workspace_members` across all pages until a matching
 * email is found or no more pages remain.
 */
export async function findWorkspaceMemberByEmail(
  fetchPage: (
    page: number,
    pageSize: number,
  ) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>,
  normalizedEmail: string,
): Promise<{
  member: WorkspaceMemberRpcItem | null;
  error: { code?: string; message?: string } | null;
}> {
  const pageSize = 100;
  let page = 1;

  while (true) {
    const { data, error } = await fetchPage(page, pageSize);
    if (error) {
      return { member: null, error };
    }

    const parsed = parseWorkspaceMembersRpcPayload(data);
    const matched = parsed.items.find(
      (m) => m.email.toLowerCase() === normalizedEmail,
    );
    if (matched) {
      return { member: matched, error: null };
    }

    if (!parsed.hasMore || parsed.items.length === 0) {
      return { member: null, error: null };
    }
    page += 1;
  }
}

/**
 * Evaluates SUPABASE_SERVICE_ROLE_KEY presence and non-placeholder format server-side
 * without ever returning or logging the secret value.
 */
export function evaluateServiceRoleKeyStatus(rawKey: string | undefined): {
  configured: boolean;
  status: SystemHealthState;
} {
  const trimmed = rawKey?.trim() ?? "";
  if (!trimmed) {
    return { configured: false, status: "not_configured" };
  }
  const looksPlaceholder = /^(your-|placeholder|changeme|example)/i.test(trimmed);
  const looksValidFormat =
    !looksPlaceholder &&
    (trimmed.startsWith("sb_secret_") || trimmed.split(".").length === 3) &&
    trimmed.length >= 24;
  return {
    configured: true,
    status: looksValidFormat ? "healthy" : "warning",
  };
}

export interface AuthAdminBanClient {
  updateUserById: (
    userId: string,
    attributes: { ban_duration: string },
  ) => Promise<{ error: { message?: string } | null }>;
}

/**
 * Applies a fail-closed Supabase Auth ban (876000h) and explicitly surfaces
 * both returned Auth errors and thrown exceptions without deleting the Auth user.
 */
export async function applyFailClosedAuthBan(
  authAdmin: AuthAdminBanClient,
  userId: string,
): Promise<{ ok: true } | { ok: false; errorMessage: string }> {
  try {
    const res = await authAdmin.updateUserById(userId, {
      ban_duration: "876000h",
    });
    if (res.error) {
      return {
        ok: false,
        errorMessage: res.error.message?.trim() || "Unknown Supabase Auth ban error",
      };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      errorMessage:
        err instanceof Error && err.message.trim()
          ? err.message
          : "Supabase Auth ban request threw an unexpected error",
    };
  }
}
