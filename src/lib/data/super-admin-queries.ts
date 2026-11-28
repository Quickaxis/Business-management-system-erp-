import "server-only";
import { requirePlatformSuperAdminPageContext } from "@/lib/auth/super-admin";
import { isMissingRelationOrFunctionError } from "@/lib/data/query-error-utils";
import { verifyActiveStorageHealth } from "@/lib/storage/service";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  sanitizePlatformAuditMetadata,
  type PlatformAdminRecord,
  type PlatformAuditLogRecord,
  type PlatformAuditTargetType,
  type PlatformOperationalStatus,
  type PlatformOverviewMetrics,
  type PlatformOverviewSeriesPoint,
  type PlatformSystemHealthSnapshot,
  type PlatformUserDirectoryItem,
  type PlatformUserMembershipSummary,
  type PlatformWorkspaceDirectoryItem,
} from "@/lib/super-admin/super-admin-utils";

export interface SuperAdminDashboardData {
  metrics: PlatformOverviewMetrics;
  workspaces: PlatformWorkspaceDirectoryItem[];
  users: PlatformUserDirectoryItem[];
  admins: PlatformAdminRecord[];
  auditLogs: PlatformAuditLogRecord[];
  health: PlatformSystemHealthSnapshot;
}

const EMPTY_METRICS: PlatformOverviewMetrics = {
  totalUsers: 0,
  activeUsers: 0,
  suspendedUsers: 0,
  totalWorkspaces: 0,
  activeWorkspaces: 0,
  suspendedWorkspaces: 0,
  companyWorkspaces: 0,
  personalWorkspaces: 0,
  totalMemberships: 0,
  activePlatformAdmins: 0,
  userSignupsSeries: [],
  workspaceCreationsSeries: [],
};

export async function getPlatformSystemHealthSnapshot(options?: {
  forceR2Refresh?: boolean;
}): Promise<{
  health: PlatformSystemHealthSnapshot;
  schemaPending: boolean;
  errorMessage?: string;
}> {
  const ctx = await requirePlatformSuperAdminPageContext();
  const supabase = await createSupabaseServerClient();
  const storageHealth = await verifyActiveStorageHealth({
    forceRefresh: options?.forceR2Refresh,
    supabase,
  });

  if (!ctx.authorized) {
    return {
      schemaPending: ctx.schemaPending,
      errorMessage: ctx.reason,
      health: {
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
        storageProvider: storageHealth.activeProvider,
        storageProviderLabel: storageHealth.providerLabel,
        storageBucketId: storageHealth.bucketId,
        storageConfigured: storageHealth.configured,
        storageStatus: storageHealth.status,
        storageBucketReachable: storageHealth.bucketReachable,
        storageUploadDownloadAvailable: storageHealth.uploadDownloadAvailable,
        storageLatencyMs: storageHealth.latencyMs,
        storageLastVerifiedAt: storageHealth.lastVerifiedAt,
        storageErrorMessage: storageHealth.errorMessage,
        storageMissingEnvVars: storageHealth.missingEnvVars,
        storagePendingCleanupsCount: null,
        cronSecretConfigured: Boolean(process.env.CRON_SECRET?.trim()),
        serviceRoleConfigured: Boolean(
          process.env.SUPABASE_SERVICE_ROLE_KEY?.trim(),
        ),
        siteUrlConfigured: Boolean(process.env.NEXT_PUBLIC_SITE_URL?.trim()),
        nodeVersion: process.version,
        uptimeSeconds: Math.floor(process.uptime()),
        checkedAt: new Date().toISOString(),
      },
    };
  }

  const started = Date.now();
  const [{ data, error }, storageMetricsRes] = await Promise.all([
    supabase.rpc("platform_get_system_health"),
    supabase.rpc("platform_get_storage_cleanup_metrics"),
  ]);
  const elapsedMs = Date.now() - started;

  let storagePendingCleanupsCount: number | null =
    !storageMetricsRes.error &&
    storageMetricsRes.data &&
    typeof storageMetricsRes.data === "object"
      ? Number(
          (storageMetricsRes.data as { pending_count?: unknown }).pending_count ??
            0,
        )
      : null;

  if (
    storagePendingCleanupsCount === null &&
    storageMetricsRes.error &&
    isMissingRelationOrFunctionError(storageMetricsRes.error)
  ) {
    const legacyBacklog = await supabase.rpc("platform_get_r2_cleanup_backlog");
    if (
      !legacyBacklog.error &&
      legacyBacklog.data &&
      typeof legacyBacklog.data === "object"
    ) {
      storagePendingCleanupsCount = Number(
        (legacyBacklog.data as { pending_count?: unknown }).pending_count ?? 0,
      );
    }
  }

  const baseRuntime = {
    storageProvider: storageHealth.activeProvider,
    storageProviderLabel: storageHealth.providerLabel,
    storageBucketId: storageHealth.bucketId,
    storageConfigured: storageHealth.configured,
    storageStatus: storageHealth.status,
    storageBucketReachable: storageHealth.bucketReachable,
    storageUploadDownloadAvailable: storageHealth.uploadDownloadAvailable,
    storageLatencyMs: storageHealth.latencyMs,
    storageLastVerifiedAt: storageHealth.lastVerifiedAt,
    storageErrorMessage: storageHealth.errorMessage,
    storageMissingEnvVars: storageHealth.missingEnvVars,
    storagePendingCleanupsCount,
    cronSecretConfigured: Boolean(process.env.CRON_SECRET?.trim()),
    serviceRoleConfigured: Boolean(
      process.env.SUPABASE_SERVICE_ROLE_KEY?.trim(),
    ),
    siteUrlConfigured: Boolean(process.env.NEXT_PUBLIC_SITE_URL?.trim()),
    nodeVersion: process.version,
    uptimeSeconds: Math.floor(process.uptime()),
  };

  if (error) {
    return {
      schemaPending: isMissingRelationOrFunctionError(error),
      errorMessage: error.message,
      health: {
        ...baseRuntime,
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
        checkedAt: new Date().toISOString(),
      },
    };
  }

  const raw = (data ?? {}) as Record<string, unknown>;
  return {
    schemaPending: false,
    health: {
      ...baseRuntime,
      dbConnected: Boolean(raw.db_connected),
      dbLatencyMs: elapsedMs,
      pgVersion:
        typeof raw.pg_version === "string" ? raw.pg_version : null,
      dbSizeBytes:
        typeof raw.db_size_bytes === "number" ? raw.db_size_bytes : null,
      latestMigration:
        typeof raw.latest_migration === "string" ? raw.latest_migration : null,
      appliedMigrationsCount:
        typeof raw.applied_migrations_count === "number"
          ? raw.applied_migrations_count
          : null,
      recurringDueBacklog:
        typeof raw.recurring_due_backlog === "number"
          ? raw.recurring_due_backlog
          : null,
      recurringLastRunAt:
        typeof raw.recurring_last_run_at === "string"
          ? raw.recurring_last_run_at
          : null,
      unreadNotificationsBacklog:
        typeof raw.unread_notifications_backlog === "number"
          ? raw.unread_notifications_backlog
          : null,
      pendingApprovalsBacklog:
        typeof raw.pending_approvals_backlog === "number"
          ? raw.pending_approvals_backlog
          : null,
      platformAuditEventsCount: Number(raw.platform_audit_events_count ?? 0),
      checkedAt:
        typeof raw.checked_at === "string"
          ? raw.checked_at
          : new Date().toISOString(),
    },
  };
}

export async function getSuperAdminControlPlaneData(): Promise<{
  data: SuperAdminDashboardData;
  schemaPending: boolean;
  errorMessage?: string;
}> {
  const ctx = await requirePlatformSuperAdminPageContext();
  const baseHealthRes = await getPlatformSystemHealthSnapshot();

  if (!ctx.authorized) {
    return {
      schemaPending: ctx.schemaPending,
      errorMessage: ctx.reason,
      data: {
        metrics: EMPTY_METRICS,
        workspaces: [],
        users: [],
        admins: [],
        auditLogs: [],
        health: baseHealthRes.health,
      },
    };
  }

  const supabase = await createSupabaseServerClient();
  const [metricsRes, wsRes, usersRes, adminsRes, auditRes] = await Promise.all([
    supabase.rpc("platform_get_overview_metrics"),
    supabase.rpc("platform_list_workspaces"),
    supabase.rpc("platform_list_users"),
    supabase.rpc("platform_list_admins"),
    supabase
      .from("platform_audit_logs")
      .select(
        "id, actor_user_id, actor_name_snapshot, action, target_type, target_id, target_label, reason, metadata, created_at",
      )
      .order("created_at", { ascending: false })
      .limit(200),
  ]);

  const anyErr =
    metricsRes.error ??
    wsRes.error ??
    usersRes.error ??
    adminsRes.error ??
    auditRes.error;

  if (anyErr && isMissingRelationOrFunctionError(anyErr)) {
    return {
      schemaPending: true,
      data: {
        metrics: EMPTY_METRICS,
        workspaces: [],
        users: [],
        admins: [],
        auditLogs: [],
        health: baseHealthRes.health,
      },
    };
  }

  if (anyErr) {
    return {
      schemaPending: false,
      errorMessage: anyErr.message,
      data: {
        metrics: EMPTY_METRICS,
        workspaces: [],
        users: [],
        admins: [],
        auditLogs: [],
        health: baseHealthRes.health,
      },
    };
  }

  const mRaw = (metricsRes.data ?? {}) as Record<string, unknown>;
  const mapSeries = (rawSeries: unknown): PlatformOverviewSeriesPoint[] => {
    if (!Array.isArray(rawSeries)) return [];
    return rawSeries.map((pt) => {
      const o = (pt ?? {}) as { day?: unknown; count?: unknown };
      return {
        day: String(o.day ?? ""),
        count: Number(o.count ?? 0),
      };
    });
  };

  const metrics: PlatformOverviewMetrics = {
    totalUsers: Number(mRaw.total_users ?? 0),
    activeUsers: Number(mRaw.active_users ?? 0),
    suspendedUsers: Number(mRaw.suspended_users ?? 0),
    totalWorkspaces: Number(mRaw.total_workspaces ?? 0),
    activeWorkspaces: Number(mRaw.active_workspaces ?? 0),
    suspendedWorkspaces: Number(mRaw.suspended_workspaces ?? 0),
    companyWorkspaces: Number(mRaw.company_workspaces ?? 0),
    personalWorkspaces: Number(mRaw.personal_workspaces ?? 0),
    totalMemberships: Number(mRaw.total_memberships ?? 0),
    activePlatformAdmins: Number(mRaw.active_platform_admins ?? 0),
    userSignupsSeries: mapSeries(mRaw.user_signups_series),
    workspaceCreationsSeries: mapSeries(mRaw.workspace_creations_series),
  };

  const workspaces: PlatformWorkspaceDirectoryItem[] = (
    (wsRes.data ?? []) as Record<string, unknown>[]
  ).map((w) => ({
    id: String(w.id),
    name: String(w.name ?? "Workspace"),
    type: w.type === "personal" ? "personal" : "company",
    businessType:
      typeof w.business_type === "string" ? w.business_type : null,
    status: (w.status === "suspended"
      ? "suspended"
      : "active") as PlatformOperationalStatus,
    suspendedAt:
      typeof w.suspended_at === "string" ? w.suspended_at : null,
    suspendedReason:
      typeof w.suspended_reason === "string" ? w.suspended_reason : null,
    ownerUserId: String(w.owner_user_id),
    ownerName: String(w.owner_name ?? "Owner"),
    ownerEmail: String(w.owner_email ?? ""),
    memberCount: Number(w.member_count ?? 0),
    createdAt: String(w.created_at ?? ""),
    updatedAt: String(w.updated_at ?? ""),
  }));

  const users: PlatformUserDirectoryItem[] = (
    (usersRes.data ?? []) as Record<string, unknown>[]
  ).map((u) => {
    const rawMem = Array.isArray(u.memberships) ? u.memberships : [];
    const memberships: PlatformUserMembershipSummary[] = rawMem.map((m) => {
      const obj = (m ?? {}) as Record<string, unknown>;
      return {
        workspaceId: String(obj.workspaceId ?? ""),
        workspaceName: String(obj.workspaceName ?? "Workspace"),
        workspaceType: obj.workspaceType === "personal" ? "personal" : "company",
        workspaceStatus:
          obj.workspaceStatus === "suspended" ? "suspended" : "active",
        role: String(obj.role ?? "member"),
        memberStatus: String(obj.memberStatus ?? "active"),
      };
    });
    return {
      userId: String(u.user_id),
      email: String(u.email ?? ""),
      fullName: String(u.full_name ?? "User"),
      accountStatus:
        u.account_status === "suspended" ? "suspended" : "active",
      statusReason:
        typeof u.status_reason === "string" ? u.status_reason : null,
      statusUpdatedAt:
        typeof u.status_updated_at === "string" ? u.status_updated_at : null,
      isPlatformAdmin: Boolean(u.is_platform_admin),
      createdAt: String(u.created_at ?? ""),
      lastSignInAt:
        typeof u.last_sign_in_at === "string" ? u.last_sign_in_at : null,
      memberships,
    };
  });

  const admins: PlatformAdminRecord[] = (
    (adminsRes.data ?? []) as Record<string, unknown>[]
  ).map((a) => ({
    userId: String(a.user_id),
    email: String(a.email ?? ""),
    fullName: String(a.full_name ?? "Admin"),
    role: "super_admin",
    status: a.status === "revoked" ? "revoked" : "active",
    grantReason:
      typeof a.grant_reason === "string" ? a.grant_reason : null,
    revokeReason:
      typeof a.revoke_reason === "string" ? a.revoke_reason : null,
    grantedByName: String(a.granted_by_name ?? "Bootstrap"),
    revokedAt: typeof a.revoked_at === "string" ? a.revoked_at : null,
    createdAt: String(a.created_at ?? ""),
  }));

  const auditLogs: PlatformAuditLogRecord[] = (
    (auditRes.data ?? []) as Record<string, unknown>[]
  ).map((l) => ({
    id: String(l.id),
    actorUserId:
      typeof l.actor_user_id === "string" ? l.actor_user_id : null,
    actorName: String(l.actor_name_snapshot || "System"),
    action: String(l.action ?? ""),
    targetType: (l.target_type ?? "system") as PlatformAuditTargetType,
    targetId: typeof l.target_id === "string" ? l.target_id : null,
    targetLabel: String(l.target_label ?? ""),
    reason: typeof l.reason === "string" ? l.reason : null,
    metadata: sanitizePlatformAuditMetadata(
      (l.metadata ?? {}) as Record<string, unknown>,
    ),
    createdAt: String(l.created_at ?? ""),
  }));

  return {
    schemaPending: false,
    data: {
      metrics,
      workspaces,
      users,
      admins,
      auditLogs,
      health: baseHealthRes.health,
    },
  };
}

