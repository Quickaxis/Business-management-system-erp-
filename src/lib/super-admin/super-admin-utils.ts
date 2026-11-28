import type {
  StorageHealthState,
  StorageProviderId,
} from "../storage/provider-config.ts";

export type PlatformAdminRole = "super_admin";
export type PlatformAdminStatus = "active" | "revoked";
export type PlatformOperationalStatus = "active" | "suspended";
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
  createdAt: string;
  updatedAt: string;
}

export interface PlatformUserMembershipSummary {
  workspaceId: string;
  workspaceName: string;
  workspaceType: "company" | "personal";
  workspaceStatus: PlatformOperationalStatus;
  role: string;
  memberStatus: string;
}

export interface PlatformUserDirectoryItem {
  userId: string;
  email: string;
  fullName: string;
  accountStatus: PlatformOperationalStatus;
  statusReason: string | null;
  statusUpdatedAt: string | null;
  isPlatformAdmin: boolean;
  createdAt: string;
  lastSignInAt: string | null;
  memberships: PlatformUserMembershipSummary[];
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
  "user.suspended": "Suspended User Account",
  "user.reactivated": "Reactivated User Account",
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

