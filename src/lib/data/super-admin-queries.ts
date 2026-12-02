import "server-only";
import { requirePlatformSuperAdminPageContext } from "@/lib/auth/super-admin";
import { isMissingRelationOrFunctionError } from "@/lib/data/query-error-utils";
import { verifyActiveStorageHealth } from "@/lib/storage/service";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  createEmptySuperAdminSectionErrors,
  createRedactedPlatformSystemHealthSnapshot,
  evaluateServiceRoleKeyStatus,
  executeAuthorizedPlatformHealthCheck,
  normalizePlatformPagination,
  PLATFORM_DEFAULT_PAGE_SIZE,
  reconcileActivePlatformAdminCount,
  sanitizePlatformAuditMetadata,
  sanitizePlatformSearchTerm,
  type PlatformAdminRecord,
  type PlatformAuditLogRecord,
  type PlatformAuditTargetType,
  type PlatformOperationalStatus,
  type PlatformOverviewMetrics,
  type PlatformOverviewSeriesPoint,
  type PlatformPaginatedResult,
  type PlatformSystemHealthSnapshot,
  type PlatformUserAccountStatus,
  type PlatformUserDetail,
  type PlatformUserDirectoryItem,
  type PlatformUserMembershipSummary,
  type PlatformWorkspaceDetail,
  type PlatformWorkspaceDirectoryItem,
  type PlatformWorkspaceMemberItem,
  type SuperAdminSectionErrors,
} from "@/lib/super-admin/super-admin-utils";

export interface SuperAdminDashboardData {
  metrics: PlatformOverviewMetrics;
  workspaces: PlatformWorkspaceDirectoryItem[];
  workspacesPage: PlatformPaginatedResult<PlatformWorkspaceDirectoryItem>;
  users: PlatformUserDirectoryItem[];
  usersPage: PlatformUserDirectoryItem[] extends never ? never : PlatformPaginatedResult<PlatformUserDirectoryItem>;
  admins: PlatformAdminRecord[];
  auditLogs: PlatformAuditLogRecord[];
  auditLogsPage: PlatformPaginatedResult<PlatformAuditLogRecord>;
  health: PlatformSystemHealthSnapshot;
  sectionErrors: SuperAdminSectionErrors;
}

function emptyPage<T>(pageSize = PLATFORM_DEFAULT_PAGE_SIZE): PlatformPaginatedResult<T> {
  return {
    items: [],
    totalCount: 0,
    page: 1,
    pageSize,
    hasMore: false,
  };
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
  return executeAuthorizedPlatformHealthCheck({
    authorize: () => requirePlatformSuperAdminPageContext(),
    loadAuthorizedSnapshot: async () => {
      const supabase = await createSupabaseServerClient();
      const storageHealth = await verifyActiveStorageHealth({
        forceRefresh: options?.forceR2Refresh,
        supabase,
      });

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
              (storageMetricsRes.data as { pending_count?: unknown })
                .pending_count ?? 0,
            )
          : null;

      if (
        storagePendingCleanupsCount === null &&
        storageMetricsRes.error &&
        isMissingRelationOrFunctionError(storageMetricsRes.error)
      ) {
        const legacyBacklog = await supabase.rpc(
          "platform_get_r2_cleanup_backlog",
        );
        if (
          !legacyBacklog.error &&
          legacyBacklog.data &&
          typeof legacyBacklog.data === "object"
        ) {
          storagePendingCleanupsCount = Number(
            (legacyBacklog.data as { pending_count?: unknown }).pending_count ??
              0,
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
        serviceRoleConfigured: evaluateServiceRoleKeyStatus(
          process.env.SUPABASE_SERVICE_ROLE_KEY,
        ).configured,
        serviceRoleStatus: evaluateServiceRoleKeyStatus(
          process.env.SUPABASE_SERVICE_ROLE_KEY,
        ).status,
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
            typeof raw.latest_migration === "string"
              ? raw.latest_migration
              : null,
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
          platformAuditEventsCount: Number(
            raw.platform_audit_events_count ?? 0,
          ),
          checkedAt:
            typeof raw.checked_at === "string"
              ? raw.checked_at
              : new Date().toISOString(),
        },
      };
    },
  });
}

function mapWorkspaceItem(w: Record<string, unknown>): PlatformWorkspaceDirectoryItem {
  return {
    id: String(w.id),
    name: String(w.name ?? "Workspace"),
    type: w.type === "personal" ? "personal" : "company",
    businessType: typeof w.business_type === "string" ? w.business_type : null,
    status: (w.status === "suspended"
      ? "suspended"
      : "active") as PlatformOperationalStatus,
    suspendedAt: typeof w.suspended_at === "string" ? w.suspended_at : null,
    suspendedReason:
      typeof w.suspended_reason === "string" ? w.suspended_reason : null,
    ownerUserId: String(w.owner_user_id),
    ownerName: String(w.owner_name ?? "Owner"),
    ownerEmail: String(w.owner_email ?? ""),
    memberCount: Number(w.active_member_count ?? w.member_count ?? 0),
    totalMemberCount: Number(w.total_member_count ?? w.member_count ?? 0),
    activeMemberCount: Number(w.active_member_count ?? w.member_count ?? 0),
    documentCount:
      typeof w.document_count === "number" ? w.document_count : null,
    storageBytes:
      typeof w.storage_bytes === "number" ? w.storage_bytes : null,
    createdAt: String(w.created_at ?? ""),
    updatedAt: String(w.updated_at ?? ""),
  };
}

function normalizeUserAccountStatus(raw: unknown): PlatformUserAccountStatus {
  if (raw === "suspended") return "suspended";
  if (raw === "active") return "active";
  return "missing_profile";
}

function mapUserItem(u: Record<string, unknown>): PlatformUserDirectoryItem {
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
      joinedAt: typeof obj.joinedAt === "string" ? obj.joinedAt : undefined,
    };
  });
  return {
    userId: String(u.user_id),
    email: String(u.email ?? ""),
    fullName: String(u.full_name ?? "User"),
    accountStatus: normalizeUserAccountStatus(u.account_status),
    statusReason: typeof u.status_reason === "string" ? u.status_reason : null,
    statusUpdatedAt:
      typeof u.status_updated_at === "string" ? u.status_updated_at : null,
    isPlatformAdmin: Boolean(u.is_platform_admin),
    createdAt: String(u.created_at ?? ""),
    lastSignInAt:
      typeof u.last_sign_in_at === "string" ? u.last_sign_in_at : null,
    memberships,
  };
}

function mapAuditItem(l: Record<string, unknown>): PlatformAuditLogRecord {
  return {
    id: String(l.id),
    actorUserId: typeof l.actor_user_id === "string" ? l.actor_user_id : null,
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
  };
}

function parseRpcPage<T>(
  raw: unknown,
  mapper: (row: Record<string, unknown>) => T,
  fallbackPage: number,
  fallbackPageSize: number,
): PlatformPaginatedResult<T> {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const items = rawItems.map((row) => mapper((row ?? {}) as Record<string, unknown>));
  const totalCount = Number(obj.total_count ?? items.length);
  const page = Number(obj.page ?? fallbackPage);
  const pageSize = Number(obj.page_size ?? fallbackPageSize);
  const hasMore = Boolean(obj.has_more ?? false);
  return { items, totalCount, page, pageSize, hasMore };
}

export async function queryPlatformWorkspacesPage(params: {
  page?: number;
  pageSize?: number;
  search?: string | null;
  status?: "all" | "active" | "suspended";
  type?: "all" | "company" | "personal";
}): Promise<{
  pageData: PlatformPaginatedResult<PlatformWorkspaceDirectoryItem>;
  errorMessage?: string;
}> {
  const ctx = await requirePlatformSuperAdminPageContext();
  const { page, pageSize } = normalizePlatformPagination(params);
  if (!ctx.authorized) {
    return { pageData: emptyPage(pageSize), errorMessage: ctx.reason };
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("platform_list_workspaces_page", {
    p_page: page,
    p_page_size: pageSize,
    p_search: sanitizePlatformSearchTerm(params.search),
    p_status: params.status ?? "all",
    p_type: params.type ?? "all",
  });
  if (error) {
    return { pageData: emptyPage(pageSize), errorMessage: error.message };
  }
  return {
    pageData: parseRpcPage(data, mapWorkspaceItem, page, pageSize),
  };
}

export async function queryPlatformUsersPage(params: {
  page?: number;
  pageSize?: number;
  search?: string | null;
  filter?: "all" | "active" | "suspended" | "admins";
  accountStatus?: "all" | "active" | "suspended" | "missing_profile";
  platformAccess?: "all" | "super_admin" | "standard";
  workspaceId?: string | null;
  workspaceRole?: "all" | "owner" | "admin" | "member" | "viewer";
  sortBy?: "created_at" | "full_name" | "last_sign_in_at";
  sortDir?: "asc" | "desc";
}): Promise<{
  pageData: PlatformPaginatedResult<PlatformUserDirectoryItem>;
  errorMessage?: string;
}> {
  const ctx = await requirePlatformSuperAdminPageContext();
  const { page, pageSize } = normalizePlatformPagination(params);
  if (!ctx.authorized) {
    return { pageData: emptyPage(pageSize), errorMessage: ctx.reason };
  }
  const supabase = await createSupabaseServerClient();
  const safeSearch = sanitizePlatformSearchTerm(params.search);

  const accountStatus =
    params.accountStatus ??
    (params.filter === "active" || params.filter === "suspended"
      ? params.filter
      : "all");
  const platformAccess =
    params.platformAccess ??
    (params.filter === "admins" ? "super_admin" : "all");

  const opRes = await supabase.rpc("platform_list_users_operational_page", {
    p_page: page,
    p_page_size: pageSize,
    p_search: safeSearch,
    p_account_status: accountStatus,
    p_platform_access: platformAccess,
    p_workspace_id: params.workspaceId ?? null,
    p_workspace_role: params.workspaceRole ?? "all",
    p_sort_by: params.sortBy ?? "created_at",
    p_sort_dir: params.sortDir ?? "desc",
  });

  if (!opRes.error) {
    return {
      pageData: parseRpcPage(opRes.data, mapUserItem, page, pageSize),
    };
  }

  if (!isMissingRelationOrFunctionError(opRes.error)) {
    return { pageData: emptyPage(pageSize), errorMessage: opRes.error.message };
  }

  const { data, error } = await supabase.rpc("platform_list_users_page", {
    p_page: page,
    p_page_size: pageSize,
    p_search: safeSearch,
    p_filter: params.filter ?? "all",
  });
  if (error) {
    return { pageData: emptyPage(pageSize), errorMessage: error.message };
  }
  return {
    pageData: parseRpcPage(data, mapUserItem, page, pageSize),
  };
}

export async function queryPlatformAuditLogsPage(params: {
  page?: number;
  pageSize?: number;
  search?: string | null;
  targetType?: string;
  action?: string | null;
  actorSearch?: string | null;
  workspaceId?: string | null;
  fromDate?: string | null;
  toDate?: string | null;
}): Promise<{
  pageData: PlatformPaginatedResult<PlatformAuditLogRecord>;
  errorMessage?: string;
}> {
  const ctx = await requirePlatformSuperAdminPageContext();
  const { page, pageSize } = normalizePlatformPagination(params);
  if (!ctx.authorized) {
    return { pageData: emptyPage(pageSize), errorMessage: ctx.reason };
  }
  const supabase = await createSupabaseServerClient();
  const safeSearch = sanitizePlatformSearchTerm(params.search);

  const filteredRes = await supabase.rpc("platform_list_audit_logs_filtered", {
    p_page: page,
    p_page_size: pageSize,
    p_search: safeSearch,
    p_target_type: params.targetType ?? "all",
    p_action: sanitizePlatformSearchTerm(params.action),
    p_actor_search: sanitizePlatformSearchTerm(params.actorSearch),
    p_workspace_id: params.workspaceId ?? null,
    p_from_date: params.fromDate ?? null,
    p_to_date: params.toDate ?? null,
  });

  if (!filteredRes.error) {
    return {
      pageData: parseRpcPage(filteredRes.data, mapAuditItem, page, pageSize),
    };
  }

  if (!isMissingRelationOrFunctionError(filteredRes.error)) {
    return {
      pageData: emptyPage(pageSize),
      errorMessage: filteredRes.error.message,
    };
  }

  const { data, error } = await supabase.rpc("platform_list_audit_logs_page", {
    p_page: page,
    p_page_size: pageSize,
    p_search: safeSearch,
    p_target_type: params.targetType ?? "all",
  });
  if (error) {
    return { pageData: emptyPage(pageSize), errorMessage: error.message };
  }
  return {
    pageData: parseRpcPage(data, mapAuditItem, page, pageSize),
  };
}

export async function queryPlatformWorkspaceMembersPage(params: {
  workspaceId: string;
  page?: number;
  pageSize?: number;
  search?: string | null;
  role?: "all" | "owner" | "admin" | "member" | "viewer";
  status?: "all" | "active" | "invited" | "suspended";
}): Promise<{
  pageData: PlatformPaginatedResult<PlatformWorkspaceMemberItem>;
  errorMessage?: string;
}> {
  const ctx = await requirePlatformSuperAdminPageContext();
  const { page, pageSize } = normalizePlatformPagination(params);
  if (!ctx.authorized) {
    return { pageData: emptyPage(pageSize), errorMessage: ctx.reason };
  }
  const supabase = await createSupabaseServerClient();
  const mapMember = (m: Record<string, unknown>): PlatformWorkspaceMemberItem => ({
    id: String(m.id ?? ""),
    userId: String(m.user_id ?? ""),
    fullName: String(m.full_name ?? "User"),
    email: String(m.email ?? ""),
    role: String(m.role ?? "member"),
    memberStatus: String(m.member_status ?? "active"),
    accountStatus: normalizeUserAccountStatus(m.account_status),
    joinedAt: String(m.joined_at ?? ""),
  });

  const filteredRes = await supabase.rpc(
    "platform_list_workspace_members_filtered",
    {
      p_workspace_id: params.workspaceId,
      p_page: page,
      p_page_size: pageSize,
      p_search: sanitizePlatformSearchTerm(params.search),
      p_role: params.role ?? "all",
      p_status: params.status ?? "all",
    },
  );

  if (!filteredRes.error) {
    return {
      pageData: parseRpcPage(filteredRes.data, mapMember, page, pageSize),
    };
  }

  if (!isMissingRelationOrFunctionError(filteredRes.error)) {
    return {
      pageData: emptyPage(pageSize),
      errorMessage: filteredRes.error.message,
    };
  }

  const { data, error } = await supabase.rpc("platform_list_workspace_members", {
    p_workspace_id: params.workspaceId,
    p_page: page,
    p_page_size: pageSize,
  });
  if (error) {
    return { pageData: emptyPage(pageSize), errorMessage: error.message };
  }
  return {
    pageData: parseRpcPage(data, mapMember, page, pageSize),
  };
}

export async function queryPlatformUserDetail(userId: string): Promise<{
  user: PlatformUserDetail | null;
  errorMessage?: string;
}> {
  const ctx = await requirePlatformSuperAdminPageContext();
  if (!ctx.authorized) {
    return { user: null, errorMessage: ctx.reason };
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("platform_get_user_detail", {
    p_user_id: userId,
  });
  if (error || !data) {
    return {
      user: null,
      errorMessage: error?.message ?? "User not found.",
    };
  }
  const raw = data as Record<string, unknown>;
  const mapped = mapUserItem(raw);
  return {
    user: {
      ...mapped,
      emailConfirmedAt:
        typeof raw.email_confirmed_at === "string"
          ? raw.email_confirmed_at
          : null,
    },
  };
}

export async function queryPlatformWorkspaceDetail(
  workspaceId: string,
): Promise<{
  workspace: PlatformWorkspaceDetail | null;
  errorMessage?: string;
}> {
  const ctx = await requirePlatformSuperAdminPageContext();
  if (!ctx.authorized) {
    return { workspace: null, errorMessage: ctx.reason };
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("platform_get_workspace_detail", {
    p_workspace_id: workspaceId,
  });
  if (error || !data) {
    return {
      workspace: null,
      errorMessage: error?.message ?? "Workspace not found.",
    };
  }
  const raw = data as Record<string, unknown>;
  const mapped = mapWorkspaceItem(raw);
  return {
    workspace: {
      ...mapped,
      totalMemberCount: Number(raw.total_member_count ?? mapped.memberCount),
      activeMemberCount: Number(raw.active_member_count ?? mapped.memberCount),
      invitedMemberCount: Number(raw.invited_member_count ?? 0),
      suspendedMemberCount: Number(raw.suspended_member_count ?? 0),
    },
  };
}

export async function getSuperAdminControlPlaneData(): Promise<{
  data: SuperAdminDashboardData;
  schemaPending: boolean;
  errorMessage?: string;
}> {
  const ctx = await requirePlatformSuperAdminPageContext();

  if (!ctx.authorized) {
    return {
      schemaPending: ctx.schemaPending,
      errorMessage: ctx.reason,
      data: {
        metrics: EMPTY_METRICS,
        workspaces: [],
        workspacesPage: emptyPage(),
        users: [],
        usersPage: emptyPage(),
        admins: [],
        auditLogs: [],
        auditLogsPage: emptyPage(),
        health: createRedactedPlatformSystemHealthSnapshot(),
        sectionErrors: createEmptySuperAdminSectionErrors(),
      },
    };
  }

  const baseHealthRes = await getPlatformSystemHealthSnapshot();

  const supabase = await createSupabaseServerClient();
  const [metricsRes, wsPageRes, usersPageRes, adminsRes, auditPageRes] =
    await Promise.all([
      supabase.rpc("platform_get_overview_metrics"),
      supabase.rpc("platform_list_workspaces_page", {
        p_page: 1,
        p_page_size: PLATFORM_DEFAULT_PAGE_SIZE,
        p_search: null,
        p_status: "all",
        p_type: "all",
      }),
      supabase.rpc("platform_list_users_page", {
        p_page: 1,
        p_page_size: PLATFORM_DEFAULT_PAGE_SIZE,
        p_search: null,
        p_filter: "all",
      }),
      supabase.rpc("platform_list_admins"),
      supabase.rpc("platform_list_audit_logs_page", {
        p_page: 1,
        p_page_size: PLATFORM_DEFAULT_PAGE_SIZE,
        p_search: null,
        p_target_type: "all",
      }),
    ]);

  const errors = [
    metricsRes.error,
    wsPageRes.error,
    usersPageRes.error,
    adminsRes.error,
    auditPageRes.error,
  ];
  const allMissingSchema =
    errors.every((e) => e !== null) &&
    errors.every((e) => isMissingRelationOrFunctionError(e));

  if (allMissingSchema) {
    return {
      schemaPending: true,
      data: {
        metrics: EMPTY_METRICS,
        workspaces: [],
        workspacesPage: emptyPage(),
        users: [],
        usersPage: emptyPage(),
        admins: [],
        auditLogs: [],
        auditLogsPage: emptyPage(),
        health: baseHealthRes.health,
        sectionErrors: createEmptySuperAdminSectionErrors(),
      },
    };
  }

  const sectionErrors: SuperAdminSectionErrors = {
    metrics: metricsRes.error ? metricsRes.error.message : null,
    workspaces: wsPageRes.error ? wsPageRes.error.message : null,
    users: usersPageRes.error ? usersPageRes.error.message : null,
    admins: adminsRes.error ? adminsRes.error.message : null,
    auditLogs: auditPageRes.error ? auditPageRes.error.message : null,
    health: baseHealthRes.errorMessage ?? null,
  };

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

  const admins: PlatformAdminRecord[] = adminsRes.error
    ? []
    : ((adminsRes.data ?? []) as Record<string, unknown>[]).map((a) => ({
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

  const mRaw = (metricsRes.data ?? {}) as Record<string, unknown>;
  const reconciledAdminCount = reconcileActivePlatformAdminCount({
    metricsCount: metricsRes.error ? null : Number(mRaw.active_platform_admins ?? 0),
    admins,
    adminsError: sectionErrors.admins,
  });

  const metrics: PlatformOverviewMetrics = metricsRes.error
    ? {
        ...EMPTY_METRICS,
        activePlatformAdmins: reconciledAdminCount ?? 0,
      }
    : {
        totalUsers: Number(mRaw.total_users ?? 0),
        activeUsers: Number(mRaw.active_users ?? 0),
        suspendedUsers: Number(mRaw.suspended_users ?? 0),
        totalWorkspaces: Number(mRaw.total_workspaces ?? 0),
        activeWorkspaces: Number(mRaw.active_workspaces ?? 0),
        suspendedWorkspaces: Number(mRaw.suspended_workspaces ?? 0),
        companyWorkspaces: Number(mRaw.company_workspaces ?? 0),
        personalWorkspaces: Number(mRaw.personal_workspaces ?? 0),
        totalMemberships: Number(mRaw.total_memberships ?? 0),
        activePlatformAdmins:
          reconciledAdminCount ?? Number(mRaw.active_platform_admins ?? 0),
        userSignupsSeries: mapSeries(mRaw.user_signups_series),
        workspaceCreationsSeries: mapSeries(mRaw.workspace_creations_series),
      };

  const workspacesPage = wsPageRes.error
    ? emptyPage<PlatformWorkspaceDirectoryItem>()
    : parseRpcPage(
        wsPageRes.data,
        mapWorkspaceItem,
        1,
        PLATFORM_DEFAULT_PAGE_SIZE,
      );
  const usersPage = usersPageRes.error
    ? emptyPage<PlatformUserDirectoryItem>()
    : parseRpcPage(
        usersPageRes.data,
        mapUserItem,
        1,
        PLATFORM_DEFAULT_PAGE_SIZE,
      );
  const auditLogsPage = auditPageRes.error
    ? emptyPage<PlatformAuditLogRecord>()
    : parseRpcPage(
        auditPageRes.data,
        mapAuditItem,
        1,
        PLATFORM_DEFAULT_PAGE_SIZE,
      );

  const health: PlatformSystemHealthSnapshot =
    !sectionErrors.auditLogs &&
    baseHealthRes.health.platformAuditEventsCount === 0 &&
    auditLogsPage.totalCount > 0
      ? {
          ...baseHealthRes.health,
          platformAuditEventsCount: auditLogsPage.totalCount,
        }
      : baseHealthRes.health;

  return {
    schemaPending: baseHealthRes.schemaPending,
    data: {
      metrics,
      workspaces: workspacesPage.items,
      workspacesPage,
      users: usersPage.items,
      usersPage,
      admins,
      auditLogs: auditLogsPage.items,
      auditLogsPage,
      health,
      sectionErrors,
    },
  };
}

