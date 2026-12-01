"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Building2,
  CheckCircle2,
  Database,
  FileClock,
  HardDrive,
  Loader2,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  UserX,
  Users,
} from "lucide-react";
import type { SuperAdminSectionTab } from "@/components/super-admin/super-admin-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  enterPlatformSupportWorkspaceAction,
  grantPlatformAdminAction,
  listWorkspaceInvitationDeliveriesAction,
  resendWorkspaceInvitationInSupportAction,
  type InvitationDeliverySummary,
  revokePlatformAdminAction,
  setUserPlatformAccountStatusAction,
  setWorkspacePlatformStatusAction,
} from "@/lib/actions/super-admin-actions";
import type { SuperAdminDashboardData } from "@/lib/data/super-admin-queries";
import {
  createLatestRequestGuard,
  evaluatePlatformAdminRevocation,
  evaluatePlatformUserStatusChange,
  formatPlatformStorageBytes,
  PLATFORM_AUDIT_ACTION_LABELS,
  type PlatformAdminRecord,
  type PlatformAuditLogRecord,
  type PlatformPaginatedResult,
  type PlatformSystemHealthSnapshot,
  type PlatformUserDirectoryItem,
  type PlatformWorkspaceDirectoryItem,
  type PlatformWorkspaceMemberItem,
} from "@/lib/super-admin/super-admin-utils";
import { cn } from "@/lib/utils";

function formatIstDateTime(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return "Unavailable";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function SuperAdminDashboard({
  initialData,
  currentAdminId,
  schemaPending = false,
  errorMessage,
}: {
  initialData: SuperAdminDashboardData;
  currentAdminId: string;
  schemaPending?: boolean;
  errorMessage?: string;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawTab = searchParams.get("tab") ?? "overview";
  const activeTab: SuperAdminSectionTab = (
    [
      "overview",
      "workspaces",
      "users",
      "admins",
      "audit",
      "health",
    ] as SuperAdminSectionTab[]
  ).includes(rawTab as SuperAdminSectionTab)
    ? (rawTab as SuperAdminSectionTab)
    : "overview";

  const [health, setHealth] = React.useState<PlatformSystemHealthSnapshot>(
    initialData.health,
  );
  const [refreshingHealth, setRefreshingHealth] = React.useState(false);
  const [healthLoadError, setHealthLoadError] = React.useState<string | null>(
    initialData.sectionErrors?.health ?? null,
  );

  const [banner, setBanner] = React.useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Filters
  const [wsSearch, setWsSearch] = React.useState("");
  const [wsStatusFilter, setWsStatusFilter] = React.useState<
    "all" | "active" | "suspended"
  >("all");
  const [wsTypeFilter, setWsTypeFilter] = React.useState<
    "all" | "company" | "personal"
  >("all");

  const [userSearch, setUserSearch] = React.useState("");
  const [userFilter, setUserFilter] = React.useState<
    "all" | "active" | "suspended" | "admins"
  >("all");

  const [auditSearch, setAuditSearch] = React.useState("");
  const [auditTargetFilter, setAuditTargetFilter] = React.useState<string>("all");

  // Server-side paginated directory state
  const [wsPageData, setWsPageData] = React.useState<
    PlatformPaginatedResult<PlatformWorkspaceDirectoryItem>
  >(initialData.workspacesPage);
  const [wsLoading, setWsLoading] = React.useState(false);
  const [wsLoadError, setWsLoadError] = React.useState<string | null>(
    initialData.sectionErrors?.workspaces ?? null,
  );

  const [userPageData, setUserPageData] = React.useState<
    PlatformPaginatedResult<PlatformUserDirectoryItem>
  >(initialData.usersPage);
  const [userLoading, setUserLoading] = React.useState(false);
  const [userLoadError, setUserLoadError] = React.useState<string | null>(
    initialData.sectionErrors?.users ?? null,
  );

  const [auditPageData, setAuditPageData] = React.useState<
    PlatformPaginatedResult<PlatformAuditLogRecord>
  >(initialData.auditLogsPage);
  const [auditLoading, setAuditLoading] = React.useState(false);
  const [auditLoadError, setAuditLoadError] = React.useState<string | null>(
    initialData.sectionErrors?.auditLogs ?? null,
  );

  // Workspace members modal state
  const [wsMembersPage, setWsMembersPage] = React.useState<
    PlatformPaginatedResult<PlatformWorkspaceMemberItem>
  >({ items: [], totalCount: 0, page: 1, pageSize: 10, hasMore: false });
  const [wsMembersLoading, setWsMembersLoading] = React.useState(false);
  const [wsMembersError, setWsMembersError] = React.useState<string | null>(null);
  const [resendingInviteEmail, setResendingInviteEmail] = React.useState<string | null>(null);
  const [wsResendFeedback, setWsResendFeedback] = React.useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [wsInviteDeliveries, setWsInviteDeliveries] = React.useState<
    Record<string, InvitationDeliverySummary>
  >({});

  // Workspace suspend/reactivate confirmation dialog
  const [wsActionTarget, setWsActionTarget] =
    React.useState<PlatformWorkspaceDirectoryItem | null>(null);
  const [wsDetailTarget, setWsDetailTarget] =
    React.useState<PlatformWorkspaceDirectoryItem | null>(null);
  const [wsReason, setWsReason] = React.useState("");
  const [wsConfirmed, setWsConfirmed] = React.useState(false);
  const [wsBusy, setWsBusy] = React.useState(false);
  const [managingWorkspaceId, setManagingWorkspaceId] = React.useState<string | null>(
    null,
  );

  async function handleManageWorkspace(ws: PlatformWorkspaceDirectoryItem) {
    if (managingWorkspaceId) return;
    setManagingWorkspaceId(ws.id);
    setBanner(null);
    const res = await enterPlatformSupportWorkspaceAction({
      workspaceId: ws.id,
    });
    setManagingWorkspaceId(null);
    if (res.status === "error") {
      setBanner({
        type: "error",
        text: res.message ?? `Unable to open ${ws.name}.`,
      });
      return;
    }
    router.push("/");
    router.refresh();
  }

  // User suspend/reactivate dialog
  const [userActionTarget, setUserActionTarget] =
    React.useState<PlatformUserDirectoryItem | null>(null);
  const [userReason, setUserReason] = React.useState("");
  const [userConfirmed, setUserConfirmed] = React.useState(false);
  const [userBusy, setUserBusy] = React.useState(false);

  // Grant & revoke super admin dialogs
  const [grantOpen, setGrantOpen] = React.useState(false);
  const [grantEmail, setGrantEmail] = React.useState("");
  const [grantReason, setGrantReason] = React.useState("");
  const [grantBusy, setGrantBusy] = React.useState(false);

  const [revokeTarget, setRevokeTarget] =
    React.useState<PlatformAdminRecord | null>(null);
  const [revokeReason, setRevokeReason] = React.useState("");
  const [revokeConfirmed, setRevokeConfirmed] = React.useState(false);
  const [revokeBusy, setRevokeBusy] = React.useState(false);

  const metrics = initialData.metrics;

  const activeAdminIds = React.useMemo(
    () =>
      initialData.admins
        .filter((a) => a.status === "active" && a.role === "super_admin")
        .map((a) => a.userId),
    [initialData.admins],
  );

  const fetchWorkspacesPage = React.useCallback(
    async (
      page: number,
      searchVal = wsSearch,
      statusVal = wsStatusFilter,
      typeVal = wsTypeFilter,
    ) => {
      setWsLoading(true);
      setWsLoadError(null);
      try {
        const params = new URLSearchParams({
          kind: "workspaces",
          page: String(page),
          pageSize: String(wsPageData.pageSize),
          status: statusVal,
          type: typeVal,
        });
        if (searchVal.trim()) params.set("search", searchVal.trim());
        const res = await fetch(`/api/super-admin/directory?${params.toString()}`, {
          cache: "no-store",
        });
        const payload = (await res.json()) as PlatformPaginatedResult<PlatformWorkspaceDirectoryItem> & {
          error?: string;
        };
        if (!res.ok) {
          setWsLoadError(payload.error ?? "Unable to load workspaces.");
          return;
        }
        setWsPageData(payload);
      } catch {
        setWsLoadError("Unable to reach platform directory endpoint.");
      } finally {
        setWsLoading(false);
      }
    },
    [wsSearch, wsStatusFilter, wsTypeFilter, wsPageData.pageSize],
  );

  const fetchUsersPage = React.useCallback(
    async (page: number, searchVal = userSearch, filterVal = userFilter) => {
      setUserLoading(true);
      setUserLoadError(null);
      try {
        const params = new URLSearchParams({
          kind: "users",
          page: String(page),
          pageSize: String(userPageData.pageSize),
          filter: filterVal,
        });
        if (searchVal.trim()) params.set("search", searchVal.trim());
        const res = await fetch(`/api/super-admin/directory?${params.toString()}`, {
          cache: "no-store",
        });
        const payload = (await res.json()) as PlatformPaginatedResult<PlatformUserDirectoryItem> & {
          error?: string;
        };
        if (!res.ok) {
          setUserLoadError(payload.error ?? "Unable to load users.");
          return;
        }
        setUserPageData(payload);
      } catch {
        setUserLoadError("Unable to reach platform directory endpoint.");
      } finally {
        setUserLoading(false);
      }
    },
    [userSearch, userFilter, userPageData.pageSize],
  );

  const fetchAuditPage = React.useCallback(
    async (page: number, searchVal = auditSearch, targetVal = auditTargetFilter) => {
      setAuditLoading(true);
      setAuditLoadError(null);
      try {
        const params = new URLSearchParams({
          kind: "audit",
          page: String(page),
          pageSize: String(auditPageData.pageSize),
          targetType: targetVal,
        });
        if (searchVal.trim()) params.set("search", searchVal.trim());
        const res = await fetch(`/api/super-admin/directory?${params.toString()}`, {
          cache: "no-store",
        });
        const payload = (await res.json()) as PlatformPaginatedResult<PlatformAuditLogRecord> & {
          error?: string;
        };
        if (!res.ok) {
          setAuditLoadError(payload.error ?? "Unable to load audit logs.");
          return;
        }
        setAuditPageData(payload);
      } catch {
        setAuditLoadError("Unable to reach platform directory endpoint.");
      } finally {
        setAuditLoading(false);
      }
    },
    [auditSearch, auditTargetFilter, auditPageData.pageSize],
  );

  const wsMembersGuardRef = React.useRef(createLatestRequestGuard());
  const wsMembersAbortRef = React.useRef<AbortController | null>(null);

  const cancelWorkspaceMembersRequests = React.useCallback(() => {
    wsMembersGuardRef.current.invalidate();
    wsMembersAbortRef.current?.abort();
    wsMembersAbortRef.current = null;
    setWsResendFeedback(null);
    setWsInviteDeliveries({});
  }, []);

  const refreshWorkspaceDeliveries = React.useCallback(async (workspaceId: string) => {
    const deliveryRes = await listWorkspaceInvitationDeliveriesAction(workspaceId);
    if (deliveryRes.status === "success" && deliveryRes.data) {
      const latestByEmail: Record<string, InvitationDeliverySummary> = {};
      for (const item of deliveryRes.data) {
        if (!latestByEmail[item.normalizedEmail]) {
          latestByEmail[item.normalizedEmail] = item;
        }
      }
      setWsInviteDeliveries(latestByEmail);
    }
  }, []);

  async function handleResendInvitation(workspaceId: string, email: string) {
    setResendingInviteEmail(email);
    setWsResendFeedback(null);
    try {
      const res = await resendWorkspaceInvitationInSupportAction({
        workspaceId,
        email,
      });
      setWsResendFeedback({
        type: res.status === "success" ? "success" : "error",
        message:
          res.message ??
          (res.status === "success"
            ? "Invitation resent."
            : "Unable to resend workspace invitation."),
      });
      await refreshWorkspaceDeliveries(workspaceId);
    } catch {
      setWsResendFeedback({
        type: "error",
        message: "Unable to resend workspace invitation. Please try again.",
      });
    } finally {
      setResendingInviteEmail(null);
    }
  }

  React.useEffect(() => {
    return () => {
      cancelWorkspaceMembersRequests();
    };
  }, [cancelWorkspaceMembersRequests]);

  const fetchWorkspaceMembers = React.useCallback(
    async (workspaceId: string, page = 1) => {
      wsMembersAbortRef.current?.abort();
      const controller = new AbortController();
      wsMembersAbortRef.current = controller;
      const reqId = wsMembersGuardRef.current.next();

      setWsMembersLoading(true);
      setWsMembersError(null);
      if (page === 1) {
        setWsMembersPage({
          items: [],
          totalCount: 0,
          page: 1,
          pageSize: 10,
          hasMore: false,
        });
      }

      try {
        const params = new URLSearchParams({
          kind: "members",
          workspaceId,
          page: String(page),
          pageSize: "10",
        });
        const res = await fetch(`/api/super-admin/directory?${params.toString()}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const payload = (await res.json()) as PlatformPaginatedResult<PlatformWorkspaceMemberItem> & {
          error?: string;
        };
        if (!wsMembersGuardRef.current.isCurrent(reqId)) {
          return;
        }
        if (!res.ok) {
          setWsMembersError(payload.error ?? "Unable to load workspace members.");
          return;
        }
        setWsMembersPage(payload);
        void refreshWorkspaceDeliveries(workspaceId);
      } catch (err) {
        if (
          (err as { name?: string } | null)?.name === "AbortError" ||
          !wsMembersGuardRef.current.isCurrent(reqId)
        ) {
          return;
        }
        setWsMembersError("Unable to load workspace members.");
      } finally {
        if (wsMembersGuardRef.current.isCurrent(reqId)) {
          setWsMembersLoading(false);
        }
      }
    },
    [refreshWorkspaceDeliveries],
  );

  const filteredWorkspaces = wsPageData.items;
  const filteredUsers = userPageData.items;
  const filteredAuditLogs = auditPageData.items;

  async function refreshHealthNow() {
    if (refreshingHealth) return;
    setRefreshingHealth(true);
    setHealthLoadError(null);
    try {
      const res = await fetch("/api/super-admin/health?refresh=1", {
        cache: "no-store",
      });
      const payload = (await res.json()) as {
        health?: PlatformSystemHealthSnapshot;
        error?: string;
      };
      if (payload.health) {
        setHealth(payload.health);
      }
      if (!res.ok && payload.error) {
        setHealthLoadError(payload.error);
        setBanner({ type: "error", text: payload.error });
      }
    } catch {
      setHealthLoadError("Failed to poll live platform health endpoint.");
      setBanner({
        type: "error",
        text: "Failed to poll live platform health endpoint.",
      });
    } finally {
      setRefreshingHealth(false);
    }
  }

  async function handleWorkspaceStatusSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!wsActionTarget || !wsConfirmed || wsBusy) return;
    setWsBusy(true);
    setBanner(null);

    const nextStatus =
      wsActionTarget.status === "suspended" ? "active" : "suspended";
    const res = await setWorkspacePlatformStatusAction({
      workspaceId: wsActionTarget.id,
      nextStatus,
      reason: wsReason,
    });

    setWsBusy(false);
    if (res.status === "error") {
      setBanner({
        type: "error",
        text: res.message ?? "Unable to update workspace status.",
      });
      return;
    }

    setWsActionTarget(null);
    setWsReason("");
    setWsConfirmed(false);
    setBanner({
      type: "success",
      text: res.message ?? "Workspace status updated.",
    });
    void fetchWorkspacesPage(wsPageData.page, wsSearch, wsStatusFilter, wsTypeFilter);
    void fetchAuditPage(1, auditSearch, auditTargetFilter);
    router.refresh();
  }

  async function handleUserStatusSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!userActionTarget || !userConfirmed || userBusy) return;
    const nextStatus =
      userActionTarget.accountStatus === "suspended" ? "active" : "suspended";
    const guard = evaluatePlatformUserStatusChange({
      actorUserId: currentAdminId,
      targetUserId: userActionTarget.userId,
      targetIsActivePlatformAdmin: userActionTarget.isPlatformAdmin,
      nextStatus,
      reason: userReason,
    });
    if (!guard.allowed) {
      setBanner({
        type: "error",
        text: guard.reason ?? "User action blocked by safety guard.",
      });
      return;
    }

    setUserBusy(true);
    setBanner(null);

    const res = await setUserPlatformAccountStatusAction({
      userId: userActionTarget.userId,
      nextStatus,
      reason: userReason,
    });

    setUserBusy(false);
    if (res.status === "error") {
      setBanner({
        type: "error",
        text: res.message ?? "Unable to update user account.",
      });
      return;
    }

    setUserActionTarget(null);
    setUserReason("");
    setUserConfirmed(false);
    setBanner({
      type: "success",
      text: res.message ?? "User status updated.",
    });
    void fetchUsersPage(userPageData.page, userSearch, userFilter);
    void fetchAuditPage(1, auditSearch, auditTargetFilter);
    router.refresh();
  }

  async function handleGrantAdminSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (grantBusy) return;
    setGrantBusy(true);
    setBanner(null);

    const res = await grantPlatformAdminAction({
      email: grantEmail,
      reason: grantReason,
    });

    setGrantBusy(false);
    if (res.status === "error") {
      setBanner({
        type: "error",
        text: res.message ?? "Unable to grant Platform Super Admin.",
      });
      return;
    }

    setGrantOpen(false);
    setGrantEmail("");
    setGrantReason("");
    setBanner({
      type: "success",
      text: res.message ?? "Platform Super Admin granted.",
    });
    router.refresh();
  }

  async function handleRevokeAdminSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!revokeTarget || !revokeConfirmed || revokeBusy) return;
    const guard = evaluatePlatformAdminRevocation({
      activeSuperAdminIds: activeAdminIds,
      targetUserId: revokeTarget.userId,
      reason: revokeReason,
    });
    if (!guard.allowed) {
      setBanner({
        type: "error",
        text: guard.reason ?? "Cannot revoke last active Super Admin.",
      });
      return;
    }

    setRevokeBusy(true);
    setBanner(null);

    const res = await revokePlatformAdminAction({
      userId: revokeTarget.userId,
      reason: revokeReason,
    });

    setRevokeBusy(false);
    if (res.status === "error") {
      setBanner({
        type: "error",
        text: res.message ?? "Unable to revoke administrator.",
      });
      return;
    }

    setRevokeTarget(null);
    setRevokeReason("");
    setRevokeConfirmed(false);
    setBanner({
      type: "success",
      text: res.message ?? "Platform Super Admin revoked.",
    });
    router.refresh();
  }

  const sectionErrors = initialData.sectionErrors;

  return (
    <div className="space-y-5">
      {/* Section Header (Left Sidebar is the single primary navigation) */}
      <div>
        <h1 className="text-xl font-bold tracking-tight text-slate-900">
          SaaS Platform Administration
        </h1>
        <p className="text-xs text-slate-500">
          Global tenancy, user governance, privilege controls &amp; verifiable telemetry — customer financial ledgers excluded.
        </p>
      </div>

      {schemaPending && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-violet-700">
          Platform Super Admin schema awaits migration{" "}
          <code>20261128000016_platform_super_admin.sql</code>.
        </div>
      )}

      {errorMessage && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-700">
          {errorMessage}
        </div>
      )}

      {banner && (
        <div
          className={cn(
            "flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs",
            banner.type === "success"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700"
              : "border-rose-500/40 bg-rose-500/10 text-rose-700",
          )}
        >
          {banner.type === "success" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <AlertTriangle className="h-4 w-4 shrink-0" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      {/* ================= OVERVIEW ================= */}
      {activeTab === "overview" && (
        <div className="space-y-5">
          {sectionErrors?.metrics && (
            <SectionErrorBanner
              message={`Overview metrics unavailable: ${sectionErrors.metrics}`}
              onRetry={() => router.refresh()}
            />
          )}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <PlatformStatCard
              icon={<Users className="h-4 w-4 text-sky-300" />}
              label="Registered Users"
              value={sectionErrors?.metrics ? null : metrics.totalUsers}
              sub={
                sectionErrors?.metrics
                  ? "Metrics query failed"
                  : `${metrics.activeUsers} active · ${metrics.suspendedUsers} suspended`
              }
            />
            <PlatformStatCard
              icon={<Building2 className="h-4 w-4 text-violet-700" />}
              label="Total Workspaces"
              value={sectionErrors?.metrics ? null : metrics.totalWorkspaces}
              sub={
                sectionErrors?.metrics
                  ? "Metrics query failed"
                  : `${metrics.activeWorkspaces} active · ${metrics.suspendedWorkspaces} suspended`
              }
            />
            <PlatformStatCard
              icon={<UserCheck className="h-4 w-4 text-emerald-700" />}
              label="Active Memberships"
              value={sectionErrors?.metrics ? null : metrics.totalMemberships}
              sub={
                sectionErrors?.metrics
                  ? "Metrics query failed"
                  : `${metrics.companyWorkspaces} company · ${metrics.personalWorkspaces} personal`
              }
            />
            <PlatformStatCard
              icon={<ShieldCheck className="h-4 w-4 text-purple-300" />}
              label="Platform Admins"
              value={
                sectionErrors?.metrics && sectionErrors?.admins
                  ? null
                  : metrics.activePlatformAdmins
              }
              sub={`DB ${health.dbConnected ? "Healthy" : "Unavailable"}${
                health.dbLatencyMs !== null ? ` (${health.dbLatencyMs}ms)` : ""
              }`}
            />
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <TrendBarCard
              title="New User Signups (Last 14 Days · IST)"
              points={metrics.userSignupsSeries}
              barColorClass="bg-sky-400"
            />
            <TrendBarCard
              title="Workspace Creations (Last 14 Days · IST)"
              points={metrics.workspaceCreationsSeries}
              barColorClass="bg-amber-400"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card className="border-slate-200 bg-white text-slate-900 shadow-xs">
              <CardHeader className="flex flex-row items-center justify-between border-b border-slate-200 pb-3">
                <div>
                  <CardTitle className="text-sm text-slate-900">
                    Recent Platform Audit Activity
                  </CardTitle>
                  <CardDescription className="text-slate-500">
                    Latest privileged operator actions across tenants &amp; admins
                  </CardDescription>
                </div>
                <Link
                  href="/super-admin?tab=audit"
                  className="text-xs font-medium text-violet-700 hover:underline"
                >
                  View All
                </Link>
              </CardHeader>
              <CardContent className="pt-3 space-y-2">
                {auditLoadError ? (
                  <SectionErrorBanner
                    message={`Audit activity unavailable: ${auditLoadError}`}
                    retrying={auditLoading}
                    onRetry={() =>
                      void fetchAuditPage(1, auditSearch, auditTargetFilter)
                    }
                  />
                ) : initialData.auditLogs.length === 0 ? (
                  <p className="py-6 text-center text-xs text-slate-500">
                    No platform admin events recorded yet.
                  </p>
                ) : (
                  initialData.auditLogs.slice(0, 6).map((log) => (
                    <div
                      key={log.id}
                      className="flex items-start justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-700 truncate">
                          {PLATFORM_AUDIT_ACTION_LABELS[log.action] ?? log.action}{" "}
                          · <span className="text-violet-700">{log.targetLabel}</span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 truncate">
                          By {log.actorName}
                          {log.reason ? ` — "${log.reason}"` : ""}
                        </div>
                      </div>
                      <span className="shrink-0 text-[10px] text-slate-500">
                        {formatIstDateTime(log.createdAt)}
                      </span>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>

            <Card className="border-slate-200 bg-white text-slate-900 shadow-xs">
              <CardHeader className="flex flex-row items-center justify-between border-b border-slate-200 pb-3">
                <div>
                  <CardTitle className="text-sm text-slate-900">
                    System Health Summary
                  </CardTitle>
                  <CardDescription className="text-slate-500">
                    Real infrastructure &amp; background worker telemetry
                  </CardDescription>
                </div>
                <Link
                  href="/super-admin?tab=health"
                  className="text-xs font-medium text-violet-700 hover:underline"
                >
                  Inspect Diagnostics
                </Link>
              </CardHeader>
              <CardContent className="pt-3 space-y-2 text-xs">
                <HealthSummaryLine
                  label="PostgreSQL Database"
                  ok={health.dbConnected}
                  detail={
                    health.dbConnected
                      ? `Connected · ${health.dbLatencyMs ?? "—"} ms · ${formatBytes(health.dbSizeBytes)}`
                      : "Unavailable"
                  }
                />
                <HealthSummaryLine
                  label={`Private Storage (${health.storageProviderLabel})`}
                  ok={health.storageBucketReachable}
                  detail={
                    health.storageBucketReachable
                      ? `Connected (${health.storageBucketId ?? "private"})`
                      : health.storageConfigured
                        ? health.storageStatus === "bucket_missing"
                          ? "Bucket migration pending"
                          : "Configured · Verification attention"
                        : "Not configured"
                  }
                />
                <HealthSummaryLine
                  label="Automated Cron Secrets"
                  ok={health.cronSecretConfigured && health.serviceRoleConfigured}
                  detail={
                    health.cronSecretConfigured && health.serviceRoleConfigured
                      ? "CRON_SECRET + Service Role ready"
                      : "Not configured in this runtime"
                  }
                />
                <HealthSummaryLine
                  label="Latest Schema Migration"
                  ok={Boolean(health.latestMigration)}
                  detail={
                    health.latestMigration
                      ? `${health.latestMigration} (${health.appliedMigrationsCount ?? "?"} applied)`
                      : "Unavailable"
                  }
                />
              </CardContent>
            </Card>
          </div>

          {/* Recent Workspace Registrations */}
          <Card className="border-slate-200 bg-white text-slate-900 shadow-xs">
            <CardHeader className="flex flex-row items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <CardTitle className="text-sm text-slate-900">
                  Recent Workspace Registrations
                </CardTitle>
                <CardDescription className="text-slate-500">
                  Latest customer tenants — click Manage to open a workspace in Business OS
                </CardDescription>
              </div>
              <Link
                href="/super-admin?tab=workspaces"
                className="text-xs font-semibold text-violet-700 hover:underline"
              >
                View All
              </Link>
            </CardHeader>
            <CardContent className="pt-3">
              {wsLoadError ? (
                <SectionErrorBanner
                  message={`Recent workspaces unavailable: ${wsLoadError}`}
                  retrying={wsLoading}
                  onRetry={() =>
                    void fetchWorkspacesPage(1, wsSearch, wsStatusFilter, wsTypeFilter)
                  }
                />
              ) : initialData.workspacesPage.items.length === 0 ? (
                <p className="py-6 text-center text-xs text-slate-500">
                  No customer workspaces registered yet.
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
                  {initialData.workspacesPage.items.slice(0, 6).map((ws) => (
                    <div
                      key={`recent-ws-${ws.id}`}
                      className="flex items-center justify-between gap-2.5 rounded-xl border border-slate-200 bg-slate-50/60 p-3"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-violet-100 text-xs font-bold text-violet-700">
                          {ws.name.trim().slice(0, 2).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-slate-900">
                            {ws.name}
                          </div>
                          <div className="truncate text-[11px] text-slate-500">
                            {ws.ownerName} · {ws.memberCount} member
                            {ws.memberCount === 1 ? "" : "s"}
                          </div>
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        disabled={managingWorkspaceId === ws.id}
                        onClick={() => void handleManageWorkspace(ws)}
                        className="h-7 shrink-0 bg-violet-600 px-2.5 text-[11px] text-white hover:bg-violet-700"
                      >
                        {managingWorkspaceId === ws.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <>
                            Manage
                            <ArrowRight className="h-3 w-3" />
                          </>
                        )}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* ================= WORKSPACES ================= */}
      {activeTab === "workspaces" && (
        <Card className="border-slate-200 bg-white text-slate-900 shadow-xs">
          <CardHeader className="border-b border-slate-200">
            <CardTitle className="text-base text-slate-900">
              Platform Workspace Directory ({wsPageData.totalCount})
            </CardTitle>
            <CardDescription className="text-slate-500">
              Workspace metadata, active document storage usage &amp; operational suspension controls. Financial records remain private to tenants.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4 space-y-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void fetchWorkspacesPage(1, wsSearch, wsStatusFilter, wsTypeFilter);
              }}
              className="flex flex-col gap-2 sm:flex-row sm:items-center"
            >
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <Input
                  value={wsSearch}
                  onChange={(e) => setWsSearch(e.target.value)}
                  placeholder="Search workspace name, owner email, or UUID..."
                  className="border-slate-200 bg-white pl-8 text-slate-900 placeholder:text-slate-500"
                />
              </div>
              <select
                value={wsStatusFilter}
                onChange={(e) => {
                  const next = e.target.value as "all" | "active" | "suspended";
                  setWsStatusFilter(next);
                  void fetchWorkspacesPage(1, wsSearch, next, wsTypeFilter);
                }}
                className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900"
              >
                <option value="all">All Statuses</option>
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
              </select>
              <select
                value={wsTypeFilter}
                onChange={(e) => {
                  const next = e.target.value as "all" | "company" | "personal";
                  setWsTypeFilter(next);
                  void fetchWorkspacesPage(1, wsSearch, wsStatusFilter, next);
                }}
                className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900"
              >
                <option value="all">All Types</option>
                <option value="company">Company</option>
                <option value="personal">Personal</option>
              </select>
              <Button
                type="submit"
                size="sm"
                variant="outline"
                disabled={wsLoading}
                className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              >
                {wsLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Search"}
              </Button>
            </form>

            {wsLoadError && (
              <SectionErrorBanner
                message={wsLoadError}
                retrying={wsLoading}
                onRetry={() =>
                  void fetchWorkspacesPage(
                    wsPageData.page,
                    wsSearch,
                    wsStatusFilter,
                    wsTypeFilter,
                  )
                }
              />
            )}

            {wsLoading && filteredWorkspaces.length === 0 ? (
              <p className="py-10 text-center text-xs text-slate-500">
                Loading workspaces...
              </p>
            ) : !wsLoadError && filteredWorkspaces.length === 0 ? (
              <p className="py-10 text-center text-xs text-slate-500">
                No workspaces match current filters.
              </p>
            ) : (
              <div className="space-y-2.5">
                {filteredWorkspaces.map((ws) => (
                  <div
                    key={ws.id}
                    className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900">
                          {ws.name}
                        </span>
                        <Badge
                          variant={ws.type === "personal" ? "info" : "outline"}
                          className="border-slate-200 text-slate-700"
                        >
                          {ws.type}
                        </Badge>
                        <Badge
                          variant={
                            ws.status === "suspended" ? "negative" : "positive"
                          }
                        >
                          {ws.status}
                        </Badge>
                      </div>
                      <div className="text-xs text-slate-500">
                        Owner: <span className="text-slate-700">{ws.ownerName}</span>{" "}
                        ({ws.ownerEmail}) · {ws.memberCount} active member
                        {ws.memberCount === 1 ? "" : "s"} · Storage:{" "}
                        <span className="text-slate-700">
                          {ws.storageBytes !== null
                            ? `${formatPlatformStorageBytes(ws.storageBytes)} (${ws.documentCount ?? 0} docs)`
                            : "Unavailable"}
                        </span>{" "}
                        · Created {formatIstDateTime(ws.createdAt)}
                      </div>
                      {ws.status === "suspended" && ws.suspendedReason && (
                        <div className="text-[11px] text-rose-700">
                          Suspension reason: {ws.suspendedReason}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <Button
                        type="button"
                        size="sm"
                        disabled={managingWorkspaceId === ws.id}
                        onClick={() => void handleManageWorkspace(ws)}
                        className="bg-violet-600 text-white hover:bg-violet-700"
                      >
                        {managingWorkspaceId === ws.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <>
                            Manage
                            <ArrowRight className="h-3.5 w-3.5" />
                          </>
                        )}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setWsDetailTarget(ws);
                          void fetchWorkspaceMembers(ws.id, 1);
                        }}
                        className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                      >
                        Metadata &amp; Members
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setWsActionTarget(ws);
                          setWsReason("");
                          setWsConfirmed(false);
                        }}
                        className={
                          ws.status === "suspended"
                            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20"
                            : "border-rose-500/40 bg-rose-500/10 text-rose-700 hover:bg-rose-500/20"
                        }
                      >
                        {ws.status === "suspended"
                          ? "Reactivate"
                          : "Suspend Workspace"}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <PaginationBar
              page={wsPageData.page}
              pageSize={wsPageData.pageSize}
              totalCount={wsPageData.totalCount}
              hasMore={wsPageData.hasMore}
              loading={wsLoading}
              onPageChange={(nextPage) =>
                void fetchWorkspacesPage(nextPage, wsSearch, wsStatusFilter, wsTypeFilter)
              }
            />
          </CardContent>
        </Card>
      )}

      {/* ================= USERS ================= */}
      {activeTab === "users" && (
        <Card className="border-slate-200 bg-white text-slate-900 shadow-xs">
          <CardHeader className="border-b border-slate-200">
            <CardTitle className="text-base text-slate-900">
              Platform User Directory ({userPageData.totalCount})
            </CardTitle>
            <CardDescription className="text-slate-500">
              Registered accounts, workspace memberships &amp; operational account status. Passwords and tokens are never exposed.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4 space-y-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void fetchUsersPage(1, userSearch, userFilter);
              }}
              className="flex flex-col gap-2 sm:flex-row sm:items-center"
            >
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <Input
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="Search by user name, email, or UUID..."
                  className="border-slate-200 bg-white pl-8 text-slate-900 placeholder:text-slate-500"
                />
              </div>
              <select
                value={userFilter}
                onChange={(e) => {
                  const next = e.target.value as
                    | "all"
                    | "active"
                    | "suspended"
                    | "admins";
                  setUserFilter(next);
                  void fetchUsersPage(1, userSearch, next);
                }}
                className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900"
              >
                <option value="all">All Users</option>
                <option value="active">Active Only</option>
                <option value="suspended">Suspended Only</option>
                <option value="admins">Platform Admins</option>
              </select>
              <Button
                type="submit"
                size="sm"
                variant="outline"
                disabled={userLoading}
                className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              >
                {userLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Search"}
              </Button>
            </form>

            {userLoadError && (
              <SectionErrorBanner
                message={userLoadError}
                retrying={userLoading}
                onRetry={() =>
                  void fetchUsersPage(userPageData.page, userSearch, userFilter)
                }
              />
            )}

            {userLoading && filteredUsers.length === 0 ? (
              <p className="py-10 text-center text-xs text-slate-500">
                Loading users...
              </p>
            ) : !userLoadError && filteredUsers.length === 0 ? (
              <p className="py-10 text-center text-xs text-slate-500">
                No users match your search.
              </p>
            ) : (
              <div className="space-y-2.5">
                {filteredUsers.map((u) => {
                  const isSelf = u.userId === currentAdminId;
                  return (
                    <div
                      key={u.userId}
                      className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-2"
                    >
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-slate-900">
                              {u.fullName}
                            </span>
                            <span className="text-xs text-slate-500">
                              {u.email}
                            </span>
                            <Badge
                              variant={
                                u.accountStatus === "suspended"
                                  ? "negative"
                                  : u.accountStatus === "missing_profile"
                                    ? "warning"
                                    : "positive"
                              }
                            >
                              {u.accountStatus === "missing_profile"
                                ? "missing profile"
                                : u.accountStatus}
                            </Badge>
                            {u.isPlatformAdmin && (
                              <Badge variant="warning">Super Admin</Badge>
                            )}
                            {isSelf && (
                              <Badge
                                variant="outline"
                                className="border-slate-200 text-slate-700"
                              >
                                Current Session
                              </Badge>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Joined {formatIstDateTime(u.createdAt)} · Last sign in:{" "}
                            {formatIstDateTime(u.lastSignInAt)}
                          </div>
                          {u.statusReason && (
                            <div className="text-[11px] text-rose-700">
                              Status note: {u.statusReason}
                            </div>
                          )}
                        </div>

                        <div className="shrink-0">
                          {isSelf ? (
                            <span className="text-[11px] text-slate-500">
                              Self-action protected
                            </span>
                          ) : u.isPlatformAdmin ? (
                            <span className="text-[11px] text-violet-700/80">
                              Revoke admin before suspending
                            </span>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setUserActionTarget(u);
                                setUserReason("");
                                setUserConfirmed(false);
                              }}
                              className={
                                u.accountStatus === "suspended"
                                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20"
                                  : "border-rose-500/40 bg-rose-500/10 text-rose-700 hover:bg-rose-500/20"
                              }
                            >
                              {u.accountStatus === "suspended" ? (
                                <>
                                  <UserCheck className="h-3.5 w-3.5" />
                                  Reactivate User
                                </>
                              ) : (
                                <>
                                  <UserX className="h-3.5 w-3.5" />
                                  Suspend User
                                </>
                              )}
                            </Button>
                          )}
                        </div>
                      </div>

                      {u.memberships.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1 border-t border-slate-200">
                          {u.memberships.map((m) => (
                            <span
                              key={`${u.userId}-${m.workspaceId}`}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-600"
                            >
                              <span>{m.workspaceName}</span>
                              <span className="text-violet-700">{m.role}</span>
                              {m.workspaceStatus === "suspended" && (
                                <span className="text-rose-400">
                                  (ws suspended)
                                </span>
                              )}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <PaginationBar
              page={userPageData.page}
              pageSize={userPageData.pageSize}
              totalCount={userPageData.totalCount}
              hasMore={userPageData.hasMore}
              loading={userLoading}
              onPageChange={(nextPage) =>
                void fetchUsersPage(nextPage, userSearch, userFilter)
              }
            />
          </CardContent>
        </Card>
      )}

      {/* ================= ADMINISTRATORS ================= */}
      {activeTab === "admins" && (
        <div className="space-y-4">
          <Card className="border-slate-200 bg-white text-slate-900 shadow-xs">
            <CardHeader className="flex flex-col gap-3 border-b border-slate-200 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle className="text-base text-slate-900">
                  Platform Super Administrators (
                  {sectionErrors?.admins
                    ? "Unavailable"
                    : `${activeAdminIds.length} Active`}
                  )
                </CardTitle>
                <CardDescription className="text-slate-500">
                  Isolated from customer workspace roles. Database triggers prevent self-promotion and block revoking the last active Super Admin.
                </CardDescription>
              </div>
              <Button
                type="button"
                size="sm"
                onClick={() => setGrantOpen(true)}
                className="bg-violet-600 text-white hover:bg-violet-700"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                Grant Super Admin
              </Button>
            </CardHeader>
            <CardContent className="pt-4 space-y-2.5">
              {sectionErrors?.admins && (
                <SectionErrorBanner
                  message={`Failed to load administrators: ${sectionErrors.admins}`}
                  onRetry={() => router.refresh()}
                />
              )}
              {initialData.admins.map((adm) => {
                const isLastActive =
                  adm.status === "active" && activeAdminIds.length <= 1;
                return (
                  <div
                    key={adm.userId}
                    className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900">
                          {adm.fullName}
                        </span>
                        <span className="text-xs text-slate-500">
                          {adm.email}
                        </span>
                        <Badge
                          variant={
                            adm.status === "active" ? "positive" : "cancelled"
                          }
                        >
                          {adm.status}
                        </Badge>
                        {adm.userId === currentAdminId && (
                          <Badge
                            variant="outline"
                            className="border-slate-200 text-slate-700"
                          >
                            You
                          </Badge>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Granted by {adm.grantedByName} on{" "}
                        {formatIstDateTime(adm.createdAt)}
                        {adm.grantReason ? ` · "${adm.grantReason}"` : ""}
                      </div>
                      {adm.status === "revoked" && adm.revokedAt && (
                        <div className="text-[11px] text-rose-700">
                          Revoked {formatIstDateTime(adm.revokedAt)}
                          {adm.revokeReason ? `: "${adm.revokeReason}"` : ""}
                        </div>
                      )}
                    </div>

                    {adm.status === "active" && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isLastActive}
                        title={
                          isLastActive
                            ? "Last active Super Admin cannot be revoked"
                            : "Revoke Platform Super Admin role"
                        }
                        onClick={() => {
                          setRevokeTarget(adm);
                          setRevokeReason("");
                          setRevokeConfirmed(false);
                        }}
                        className="border-rose-500/40 bg-rose-500/10 text-rose-700 hover:bg-rose-500/20 disabled:opacity-40"
                      >
                        {isLastActive ? "Last Active Protected" : "Revoke Role"}
                      </Button>
                    )}
                  </div>
                );
              })}
            </CardContent>
          </Card>

          <Card className="border-slate-200 bg-white text-slate-900 shadow-xs">
            <CardHeader className="border-b border-slate-200">
              <CardTitle className="text-sm text-slate-900">
                Out-of-Band First-Admin Bootstrap Reference
              </CardTitle>
              <CardDescription className="text-slate-500">
                No email or secret is ever hardcoded. The initial Super Admin is provisioned once via Postgres SQL / Service Role RPC when <code>platform_admins</code> is empty:
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-3 text-xs">
              <pre className="overflow-x-auto rounded-xl border border-slate-200 bg-slate-950 p-3 text-slate-600">
{`SELECT public.bootstrap_first_platform_admin(
  '<REGISTERED_AUTH_USER_UUID>'::uuid,
  'Initial platform operator bootstrap'
);`}
              </pre>
            </CardContent>
          </Card>
        </div>
      )}

      {/* ================= AUDIT TRAIL ================= */}
      {activeTab === "audit" && (
        <Card className="border-slate-200 bg-white text-slate-900 shadow-xs">
          <CardHeader className="border-b border-slate-200">
            <CardTitle className="flex items-center gap-2 text-base text-slate-900">
              <FileClock className="h-4 w-4 text-violet-700" />
              <span>Immutable Platform Audit Logs ({auditPageData.totalCount})</span>
            </CardTitle>
            <CardDescription className="text-slate-500">
              Append-only log of workspace suspensions, user actions, and platform privilege updates. Customer financial payloads are omitted.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4 space-y-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void fetchAuditPage(1, auditSearch, auditTargetFilter);
              }}
              className="flex flex-col gap-2 sm:flex-row sm:items-center"
            >
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <Input
                  value={auditSearch}
                  onChange={(e) => setAuditSearch(e.target.value)}
                  placeholder="Search actor, action, target, or reason..."
                  className="border-slate-200 bg-white pl-8 text-slate-900 placeholder:text-slate-500"
                />
              </div>
              <select
                value={auditTargetFilter}
                onChange={(e) => {
                  const next = e.target.value;
                  setAuditTargetFilter(next);
                  void fetchAuditPage(1, auditSearch, next);
                }}
                className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900"
              >
                <option value="all">All Targets</option>
                <option value="workspace">Workspaces</option>
                <option value="user">Users</option>
                <option value="platform_admin">Platform Admins</option>
              </select>
              <Button
                type="submit"
                size="sm"
                variant="outline"
                disabled={auditLoading}
                className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              >
                {auditLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Search"}
              </Button>
            </form>

            {auditLoadError && (
              <SectionErrorBanner
                message={auditLoadError}
                retrying={auditLoading}
                onRetry={() =>
                  void fetchAuditPage(
                    auditPageData.page,
                    auditSearch,
                    auditTargetFilter,
                  )
                }
              />
            )}

            <div className="space-y-2">
              {auditLoading && filteredAuditLogs.length === 0 ? (
                <p className="py-10 text-center text-xs text-slate-500">
                  Loading audit logs...
                </p>
              ) : !auditLoadError && filteredAuditLogs.length === 0 ? (
                <p className="py-10 text-center text-xs text-slate-500">
                  No platform audit events match your filter.
                </p>
              ) : (
                filteredAuditLogs.map((log) => (
                  <div
                    key={log.id}
                    className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 text-xs space-y-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge
                          variant="outline"
                          className="border-violet-200 bg-violet-50 text-violet-700"
                        >
                          {PLATFORM_AUDIT_ACTION_LABELS[log.action] ?? log.action}
                        </Badge>
                        <span className="font-semibold text-slate-900">
                          {log.targetLabel}
                        </span>
                      </div>
                      <span className="text-[11px] text-slate-500">
                        {formatIstDateTime(log.createdAt)} IST
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Actor: <span className="text-slate-700">{log.actorName}</span> ·
                      Target type: {log.targetType}
                      {log.reason ? ` · Reason: "${log.reason}"` : ""}
                    </div>
                  </div>
                ))
              )}
            </div>

            <PaginationBar
              page={auditPageData.page}
              pageSize={auditPageData.pageSize}
              totalCount={auditPageData.totalCount}
              hasMore={auditPageData.hasMore}
              loading={auditLoading}
              onPageChange={(nextPage) =>
                void fetchAuditPage(nextPage, auditSearch, auditTargetFilter)
              }
            />
          </CardContent>
        </Card>
      )}

      {/* ================= SYSTEM HEALTH ================= */}
      {activeTab === "health" && (
        <div className="space-y-4">
          {healthLoadError && (
            <SectionErrorBanner
              message={healthLoadError}
              retrying={refreshingHealth}
              onRetry={() => void refreshHealthNow()}
            />
          )}
          <Card className="border-slate-200 bg-white text-slate-900 shadow-xs">
            <CardHeader className="flex flex-row items-center justify-between border-b border-slate-200">
              <div>
                <CardTitle className="flex items-center gap-2 text-base text-slate-900">
                  <Activity className="h-4 w-4 text-emerald-700" />
                  <span>Verifiable System Health &amp; Telemetry</span>
                </CardTitle>
                <CardDescription className="text-slate-500">
                  Last checked: {formatIstDateTime(health.checkedAt)} IST · Unavailable telemetry is reported explicitly rather than estimated.
                </CardDescription>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={refreshingHealth}
                onClick={() => void refreshHealthNow()}
                className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              >
                {refreshingHealth ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                Re-check Live
              </Button>
            </CardHeader>
            <CardContent className="pt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
              <HealthTile
                icon={<Database className="h-4 w-4 text-sky-300" />}
                title="PostgreSQL Connectivity"
                status={health.dbConnected ? "Healthy" : "Unavailable"}
                ok={health.dbConnected}
                rows={[
                  {
                    label: "Round-trip latency",
                    value:
                      health.dbLatencyMs !== null
                        ? `${health.dbLatencyMs} ms`
                        : "Unavailable",
                  },
                  {
                    label: "Database size",
                    value: formatBytes(health.dbSizeBytes),
                  },
                  {
                    label: "Latest migration",
                    value: health.latestMigration ?? "Unavailable",
                  },
                  {
                    label: "Applied migrations",
                    value:
                      health.appliedMigrationsCount !== null
                        ? String(health.appliedMigrationsCount)
                        : "Unavailable",
                  },
                ]}
              />

              <HealthTile
                icon={<Server className="h-4 w-4 text-emerald-700" />}
                title="Application & Cron Runtime"
                status="Online"
                ok={true}
                rows={[
                  { label: "Node.js runtime", value: health.nodeVersion },
                  {
                    label: "Process uptime",
                    value: `${health.uptimeSeconds}s`,
                  },
                  {
                    label: "CRON_SECRET",
                    value: health.cronSecretConfigured
                      ? "Configured"
                      : "Not configured",
                  },
                  {
                    label: "Service role key",
                    value: health.serviceRoleConfigured
                      ? "Configured"
                      : "Not configured",
                  },
                ]}
              />

              <HealthTile
                icon={<HardDrive className="h-4 w-4 text-purple-300" />}
                title="Storage Provider & Auth Configuration"
                status={
                  health.storageBucketReachable
                    ? "Connected"
                    : health.storageConfigured
                      ? "Attention"
                      : "Not Configured"
                }
                ok={health.storageBucketReachable && health.siteUrlConfigured}
                rows={[
                  {
                    label: "Active storage provider",
                    value: health.storageProviderLabel,
                  },
                  {
                    label: "Bucket configuration",
                    value: health.storageConfigured
                      ? health.storageBucketId
                        ? `Configured (${health.storageBucketId})`
                        : "Configured"
                      : health.storageMissingEnvVars.length > 0
                        ? `Missing (${health.storageMissingEnvVars.join(", ")})`
                        : "Not configured",
                  },
                  {
                    label: "Storage connectivity",
                    value:
                      health.storageStatus === "connected"
                        ? `Reachable${health.storageLatencyMs !== null ? ` (${health.storageLatencyMs} ms)` : ""}`
                        : health.storageStatus === "not_configured"
                          ? "Not configured"
                          : health.storageStatus === "auth_error"
                            ? "Authentication / RLS denied"
                            : health.storageStatus === "bucket_missing"
                              ? "Bucket missing (migration 018 pending)"
                              : health.storageStatus === "invalid_config"
                                ? "Invalid configuration"
                                : "Unreachable",
                  },
                  {
                    label: "Upload / download",
                    value: health.storageUploadDownloadAvailable
                      ? "Available"
                      : "Unavailable",
                  },
                  {
                    label: "Last verified",
                    value: health.storageLastVerifiedAt
                      ? formatIstDateTime(health.storageLastVerifiedAt)
                      : "Not verified",
                  },
                  ...(health.storageErrorMessage
                    ? [
                        {
                          label: "Storage diagnostic",
                          value: health.storageErrorMessage,
                        },
                      ]
                    : []),
                  {
                    label: "Pending storage cleanups",
                    value:
                      health.storagePendingCleanupsCount !== null
                        ? String(health.storagePendingCleanupsCount)
                        : "Unavailable (migrations 017/018 pending)",
                  },
                  {
                    label: "NEXT_PUBLIC_SITE_URL",
                    value: health.siteUrlConfigured
                      ? "Configured"
                      : "Not configured",
                  },
                  {
                    label: "Platform audit events",
                    value: String(health.platformAuditEventsCount),
                  },
                ]}
              />

              <HealthTile
                icon={<ShieldAlert className="h-4 w-4 text-violet-700" />}
                title="Background Queues & Telemetry"
                status={
                  health.recurringDueBacklog !== null ? "Tracked" : "Unavailable"
                }
                ok={health.recurringDueBacklog !== null}
                rows={[
                  {
                    label: "Due auto-recurring queue",
                    value:
                      health.recurringDueBacklog !== null
                        ? String(health.recurringDueBacklog)
                        : "Unavailable (migration 011 pending)",
                  },
                  {
                    label: "Last recurring run",
                    value: health.recurringLastRunAt
                      ? formatIstDateTime(health.recurringLastRunAt)
                      : "Unavailable",
                  },
                  {
                    label: "Unread notifications",
                    value:
                      health.unreadNotificationsBacklog !== null
                        ? String(health.unreadNotificationsBacklog)
                        : "Unavailable (migration 012 pending)",
                  },
                  {
                    label: "Pending approvals",
                    value:
                      health.pendingApprovalsBacklog !== null
                        ? String(health.pendingApprovalsBacklog)
                        : "Unavailable (migration 015 pending)",
                  },
                ]}
              />
            </CardContent>
          </Card>
        </div>
      )}

      {/* Workspace Metadata & Members Drawer/Modal */}
      <Dialog
        open={Boolean(wsDetailTarget)}
        onOpenChange={(o) => {
          if (!o) {
            cancelWorkspaceMembersRequests();
            setWsMembersLoading(false);
            setWsMembersError(null);
            setWsDetailTarget(null);
          }
        }}
      >
        <DialogContent className="max-w-lg border-slate-200 bg-white text-slate-900 shadow-xs max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-slate-900">
              Workspace Metadata &amp; Members
            </DialogTitle>
            <DialogDescription className="text-slate-500">
              Structural tenancy record, active document storage &amp; member directory — private customer documents and transactions are excluded.
            </DialogDescription>
          </DialogHeader>
          {wsDetailTarget && (
            <div className="space-y-4 text-xs">
              <div className="space-y-2">
                <MetaRow label="ID" value={wsDetailTarget.id} mono />
                <MetaRow label="Name" value={wsDetailTarget.name} />
                <MetaRow label="Type" value={wsDetailTarget.type} />
                <MetaRow
                  label="Business Type"
                  value={wsDetailTarget.businessType ?? "—"}
                />
                <MetaRow label="Status" value={wsDetailTarget.status} />
                <MetaRow
                  label="Owner"
                  value={`${wsDetailTarget.ownerName} (${wsDetailTarget.ownerEmail})`}
                />
                <MetaRow
                  label="Active Members"
                  value={String(wsDetailTarget.memberCount)}
                />
                <MetaRow
                  label="Active Storage"
                  value={
                    wsDetailTarget.storageBytes !== null
                      ? `${formatPlatformStorageBytes(wsDetailTarget.storageBytes)} (${wsDetailTarget.documentCount ?? 0} active docs)`
                      : "Unavailable"
                  }
                />
                <MetaRow
                  label="Created"
                  value={formatIstDateTime(wsDetailTarget.createdAt)}
                />
                {wsDetailTarget.suspendedAt && (
                  <MetaRow
                    label="Suspended At"
                    value={formatIstDateTime(wsDetailTarget.suspendedAt)}
                  />
                )}
                {wsDetailTarget.suspendedReason && (
                  <MetaRow
                    label="Suspension Reason"
                    value={wsDetailTarget.suspendedReason}
                  />
                )}
              </div>

              <div className="border-t border-slate-200 pt-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700">
                    Workspace Members ({wsMembersPage.totalCount})
                  </span>
                  {wsMembersLoading && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-500" />
                  )}
                </div>

                {wsResendFeedback && (
                  <div
                    role="status"
                    className={`rounded-lg border px-3 py-2 text-xs ${
                      wsResendFeedback.type === "success"
                        ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                        : "border-rose-200 bg-rose-50 text-rose-900"
                    }`}
                  >
                    {wsResendFeedback.message}
                  </div>
                )}

                {wsMembersError ? (
                  <p className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-rose-700">
                    {wsMembersError}
                  </p>
                ) : wsMembersLoading && wsMembersPage.items.length === 0 ? (
                  <p className="py-4 text-center text-slate-500">
                    Loading workspace members...
                  </p>
                ) : wsMembersPage.items.length === 0 ? (
                  <p className="py-4 text-center text-slate-500">
                    No members found in this workspace.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {wsMembersPage.items.map((m) => {
                      const latestDelivery = m.email
                        ? wsInviteDeliveries[m.email.toLowerCase()]
                        : undefined;
                      return (
                      <div
                        key={m.id}
                        className="flex flex-col gap-1 rounded-lg border border-slate-200 bg-slate-50/60 p-2.5 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-slate-900 truncate">
                            {m.fullName}{" "}
                            <span className="text-slate-500 font-normal">
                              ({m.email || "No email"})
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Joined {formatIstDateTime(m.joinedAt)}
                          </div>
                          {m.memberStatus === "invited" && latestDelivery?.deliveryStatus === "unknown" && (
                            <div className="text-[11px] font-medium text-amber-700">
                              Previous provider outcome could not be determined. Retry explicitly.
                            </div>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <Badge
                            variant="outline"
                            className="border-violet-200 bg-violet-50 text-violet-700"
                          >
                            {m.role}
                          </Badge>
                          <Badge
                            variant={
                              m.memberStatus === "active"
                                ? "positive"
                                : "cancelled"
                            }
                          >
                            {m.memberStatus}
                          </Badge>
                          {m.memberStatus === "invited" && latestDelivery && (
                            <Badge
                              variant={
                                latestDelivery.deliveryStatus === "sent"
                                  ? "positive"
                                  : latestDelivery.deliveryStatus === "failed"
                                    ? "negative"
                                    : "warning"
                              }
                            >
                              delivery: {latestDelivery.deliveryStatus}
                            </Badge>
                          )}
                          {m.memberStatus === "invited" && m.email && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={resendingInviteEmail === m.email}
                              onClick={() =>
                                void handleResendInvitation(
                                  wsDetailTarget.id,
                                  m.email,
                                )
                              }
                            >
                              {resendingInviteEmail === m.email
                                ? "Resending..."
                                : "Resend Invitation"}
                            </Button>
                          )}
                          {m.accountStatus === "suspended" && (
                            <Badge variant="negative">account suspended</Badge>
                          )}
                          {m.accountStatus === "missing_profile" && (
                            <Badge variant="warning">missing profile</Badge>
                          )}
                        </div>
                      </div>
                      );
                    })}
                  </div>
                )}

                <PaginationBar
                  page={wsMembersPage.page}
                  pageSize={wsMembersPage.pageSize}
                  totalCount={wsMembersPage.totalCount}
                  hasMore={wsMembersPage.hasMore}
                  loading={wsMembersLoading}
                  onPageChange={(nextPage) =>
                    void fetchWorkspaceMembers(wsDetailTarget.id, nextPage)
                  }
                />
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Workspace Suspend/Reactivate Confirmation Dialog */}
      <Dialog
        open={Boolean(wsActionTarget)}
        onOpenChange={(o) => !o && setWsActionTarget(null)}
      >
        <DialogContent className="max-w-md border-slate-200 bg-white text-slate-900 shadow-xs">
          <DialogHeader>
            <DialogTitle className="text-slate-900">
              {wsActionTarget?.status === "suspended"
                ? `Reactivate "${wsActionTarget?.name}"`
                : `Suspend "${wsActionTarget?.name}"`}
            </DialogTitle>
            <DialogDescription className="text-slate-500">
              {wsActionTarget?.status === "suspended"
                ? "Restore workspace access and mutations for existing members."
                : "Suspending preserves 100% of workspace records safely while blocking tenant access/mutations."}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleWorkspaceStatusSubmit} className="space-y-3">
            <div>
              <label
                htmlFor="ws-status-reason"
                className="mb-1 block text-xs font-medium text-slate-700"
              >
                Mandatory Administrative Reason
              </label>
              <Input
                id="ws-status-reason"
                required
                minLength={3}
                value={wsReason}
                onChange={(e) => setWsReason(e.target.value)}
                placeholder="Billing hold, abuse check, or tenant request..."
                className="border-slate-200 bg-white text-slate-900"
              />
            </div>
            <label className="flex items-start gap-2 text-xs text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={wsConfirmed}
                onChange={(e) => setWsConfirmed(e.target.checked)}
                className="mt-0.5 accent-amber-400"
              />
              <span>
                I confirm this privileged workspace action will be recorded permanently in Platform Audit Logs.
              </span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setWsActionTarget(null)}
                className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={!wsConfirmed || wsReason.trim().length < 3 || wsBusy}
                className="bg-violet-600 text-white hover:bg-violet-700"
              >
                {wsBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Confirm
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* User Suspend/Reactivate Confirmation Dialog */}
      <Dialog
        open={Boolean(userActionTarget)}
        onOpenChange={(o) => !o && setUserActionTarget(null)}
      >
        <DialogContent className="max-w-md border-slate-200 bg-white text-slate-900 shadow-xs">
          <DialogHeader>
            <DialogTitle className="text-slate-900">
              {userActionTarget?.accountStatus === "suspended"
                ? `Reactivate ${userActionTarget?.email}`
                : `Suspend ${userActionTarget?.email}`}
            </DialogTitle>
            <DialogDescription className="text-slate-500">
              {userActionTarget?.accountStatus === "suspended"
                ? "Re-enable sign-in and workspace session access for this account."
                : "Blocks app session access without deleting user or workspace history."}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleUserStatusSubmit} className="space-y-3">
            <div>
              <label
                htmlFor="user-status-reason"
                className="mb-1 block text-xs font-medium text-slate-700"
              >
                Mandatory Reason
              </label>
              <Input
                id="user-status-reason"
                required
                minLength={3}
                value={userReason}
                onChange={(e) => setUserReason(e.target.value)}
                placeholder="Account compromise, offboarding, or verification hold..."
                className="border-slate-200 bg-white text-slate-900"
              />
            </div>
            <label className="flex items-start gap-2 text-xs text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={userConfirmed}
                onChange={(e) => setUserConfirmed(e.target.checked)}
                className="mt-0.5 accent-amber-400"
              />
              <span>
                I confirm this user governance change and understand it is audited.
              </span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setUserActionTarget(null)}
                className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  !userConfirmed || userReason.trim().length < 3 || userBusy
                }
                className="bg-violet-600 text-white hover:bg-violet-700"
              >
                {userBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Confirm
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Grant Super Admin Dialog */}
      <Dialog open={grantOpen} onOpenChange={setGrantOpen}>
        <DialogContent className="max-w-md border-slate-200 bg-white text-slate-900 shadow-xs">
          <DialogHeader>
            <DialogTitle className="text-slate-900">
              Grant Platform Super Admin
            </DialogTitle>
            <DialogDescription className="text-slate-500">
              User must already hold an active registered account in Auth.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleGrantAdminSubmit} className="space-y-3">
            <div>
              <label
                htmlFor="grant-admin-email"
                className="mb-1 block text-xs font-medium text-slate-700"
              >
                Registered User Email
              </label>
              <Input
                id="grant-admin-email"
                type="email"
                required
                value={grantEmail}
                onChange={(e) => setGrantEmail(e.target.value)}
                placeholder="operator@company.com"
                className="border-slate-200 bg-white text-slate-900"
              />
            </div>
            <div>
              <label
                htmlFor="grant-admin-reason"
                className="mb-1 block text-xs font-medium text-slate-700"
              >
                Justification Reason
              </label>
              <Input
                id="grant-admin-reason"
                required
                minLength={3}
                value={grantReason}
                onChange={(e) => setGrantReason(e.target.value)}
                placeholder="Primary backup SaaS operator..."
                className="border-slate-200 bg-white text-slate-900"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setGrantOpen(false)}
                className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={grantBusy || grantReason.trim().length < 3}
                className="bg-violet-600 text-white hover:bg-violet-700"
              >
                {grantBusy && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                Grant Role
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Revoke Super Admin Dialog */}
      <Dialog
        open={Boolean(revokeTarget)}
        onOpenChange={(o) => !o && setRevokeTarget(null)}
      >
        <DialogContent className="max-w-md border-slate-200 bg-white text-slate-900 shadow-xs">
          <DialogHeader>
            <DialogTitle className="text-slate-900">
              Revoke Platform Admin: {revokeTarget?.email}
            </DialogTitle>
            <DialogDescription className="text-slate-500">
              Removes platform-wide SaaS access while keeping workspace ownership intact.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleRevokeAdminSubmit} className="space-y-3">
            <div>
              <label
                htmlFor="revoke-admin-reason"
                className="mb-1 block text-xs font-medium text-slate-700"
              >
                Revocation Reason
              </label>
              <Input
                id="revoke-admin-reason"
                required
                minLength={3}
                value={revokeReason}
                onChange={(e) => setRevokeReason(e.target.value)}
                placeholder="Role rotation / offboarding..."
                className="border-slate-200 bg-white text-slate-900"
              />
            </div>
            <label className="flex items-start gap-2 text-xs text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={revokeConfirmed}
                onChange={(e) => setRevokeConfirmed(e.target.checked)}
                className="mt-0.5 accent-amber-400"
              />
              <span>I confirm revoking Platform Super Admin privileges.</span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setRevokeTarget(null)}
                className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  !revokeConfirmed || revokeReason.trim().length < 3 || revokeBusy
                }
                className="bg-rose-500 text-white hover:bg-rose-400"
              >
                {revokeBusy && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                Revoke Role
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SectionErrorBanner({
  message,
  retrying = false,
  onRetry,
}: {
  message: string;
  retrying?: boolean;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-700">
      <div className="flex items-center gap-2 min-w-0">
        <AlertTriangle className="h-4 w-4 shrink-0 text-rose-700" />
        <span className="break-words">{message}</span>
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={retrying}
        onClick={onRetry}
        className="h-7 shrink-0 border-rose-400/40 bg-rose-500/15 px-2.5 text-[11px] text-rose-800 hover:bg-rose-500/25"
      >
        {retrying ? <Loader2 className="h-3 w-3 animate-spin" /> : "Retry"}
      </Button>
    </div>
  );
}

function PlatformStatCard({
  icon,
  label,
  value,
  sub,
}: {
  icon: React.ReactNode;
  label: string;
  value: number | null;
  sub: string;
}) {
  return (
    <Card className="border-slate-200 bg-white text-slate-900 shadow-xs">
      <CardContent className="p-4 space-y-1.5">
        <div className="flex items-center justify-between text-xs text-slate-500">
          <span>{label}</span>
          {icon}
        </div>
        <div className="text-2xl font-bold tabular-nums text-slate-900">
          {value === null ? (
            <span className="text-base font-semibold text-rose-700">
              Unavailable
            </span>
          ) : (
            value.toLocaleString("en-IN")
          )}
        </div>
        <div className="text-[11px] text-slate-500 truncate">{sub}</div>
      </CardContent>
    </Card>
  );
}

function TrendBarCard({
  title,
  points,
  barColorClass,
}: {
  title: string;
  points: { day: string; count: number }[];
  barColorClass: string;
}) {
  const maxVal = Math.max(1, ...points.map((p) => p.count));
  const total = points.reduce((acc, p) => acc + p.count, 0);
  return (
    <Card className="border-slate-200 bg-white text-slate-900 shadow-xs">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm text-slate-900">{title}</CardTitle>
          <span className="text-xs font-semibold tabular-nums text-slate-600">
            {total} total
          </span>
        </div>
      </CardHeader>
      <CardContent className="pt-2">
        {points.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">
            Trend telemetry unavailable
          </div>
        ) : (
          <div className="flex h-28 items-end gap-1.5 pt-2">
            {points.map((pt) => {
              const pct = Math.max(6, Math.round((pt.count / maxVal) * 100));
              return (
                <div
                  key={pt.day}
                  className="flex flex-1 flex-col items-center gap-1"
                  title={`${pt.day}: ${pt.count}`}
                >
                  <span className="text-[10px] tabular-nums text-slate-500">
                    {pt.count > 0 ? pt.count : ""}
                  </span>
                  <div className="w-full flex items-end h-16">
                    <div
                      style={{ height: `${pt.count === 0 ? 4 : pct}%` }}
                      className={cn(
                        "w-full rounded-t-sm transition-all",
                        pt.count === 0 ? "bg-slate-800" : barColorClass,
                      )}
                    />
                  </div>
                  <span className="text-[9px] text-slate-500">
                    {pt.day.slice(8)}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function HealthSummaryLine({
  label,
  ok,
  detail,
}: {
  label: string;
  ok: boolean;
  detail: string;
}) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2">
      <span className="text-slate-600 font-medium">{label}</span>
      <span
        className={cn(
          "text-right text-[11px]",
          ok ? "text-emerald-700" : "text-violet-700",
        )}
      >
        {detail}
      </span>
    </div>
  );
}

function HealthTile({
  icon,
  title,
  status,
  ok,
  rows,
}: {
  icon: React.ReactNode;
  title: string;
  status: string;
  ok: boolean;
  rows: { label: string; value: string }[];
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-2.5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          {icon}
          <span>{title}</span>
        </div>
        <Badge variant={ok ? "positive" : "warning"}>{status}</Badge>
      </div>
      <div className="space-y-1.5 text-xs">
        {rows.map((r) => (
          <div
            key={r.label}
            className="flex items-center justify-between gap-2 border-b border-slate-100 pb-1 last:border-b-0 last:pb-0"
          >
            <span className="text-slate-500">{r.label}</span>
            <span className="font-mono text-[11px] text-slate-700 text-right">
              {r.value}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function MetaRow({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-1.5 last:border-b-0">
      <span className="text-slate-500 shrink-0">{label}</span>
      <span
        className={cn(
          "text-right text-slate-700 break-all",
          mono && "font-mono text-[11px]",
        )}
      >
        {value}
      </span>
    </div>
  );
}

function PaginationBar({
  page,
  pageSize,
  totalCount,
  hasMore,
  loading,
  onPageChange,
}: {
  page: number;
  pageSize: number;
  totalCount: number;
  hasMore: boolean;
  loading: boolean;
  onPageChange: (nextPage: number) => void;
}) {
  const totalPages = Math.max(1, Math.ceil(totalCount / Math.max(1, pageSize)));
  if (totalCount <= pageSize && page === 1) {
    return null;
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3 text-xs text-slate-500">
      <span>
        Page {page} of {totalPages} ({totalCount} total)
      </span>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={loading || page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
        >
          Previous
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={loading || !hasMore}
          onClick={() => onPageChange(page + 1)}
          className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
        >
          Next
        </Button>
      </div>
    </div>
  );
}

