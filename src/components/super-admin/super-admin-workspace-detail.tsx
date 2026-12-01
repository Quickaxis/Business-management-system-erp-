"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Building2,
  ExternalLink,
  Loader2,
  MailPlus,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  UserPlus,
} from "lucide-react";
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
  assignWorkspaceMemberAction,
  enterPlatformSupportWorkspaceAction,
  inviteWorkspaceMemberInSupportAction,
  listWorkspaceInvitationDeliveriesAction,
  removeWorkspaceMemberAction,
  resendWorkspaceInvitationInSupportAction,
  setWorkspacePlatformStatusAction,
  updatePlatformWorkspaceAction,
  type InvitationDeliverySummary,
} from "@/lib/actions/super-admin-actions";
import {
  createLatestRequestGuard,
  formatPlatformStorageBytes,
  type PlatformAuditLogRecord,
  type PlatformPaginatedResult,
  type PlatformUserDirectoryItem,
  type PlatformWorkspaceDetail,
  type PlatformWorkspaceMemberItem,
} from "@/lib/super-admin/super-admin-utils";

type WorkspaceManageTab = "overview" | "members" | "settings" | "audit";

function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

export function SuperAdminWorkspaceDetail({
  workspace,
  initialMembersPage,
  initialAuditPage,
  allUsers,
  initialSupportSessionActive,
}: {
  workspace: PlatformWorkspaceDetail;
  initialMembersPage: PlatformPaginatedResult<PlatformWorkspaceMemberItem>;
  initialAuditPage: PlatformPaginatedResult<PlatformAuditLogRecord>;
  allUsers: PlatformUserDirectoryItem[];
  initialSupportSessionActive: boolean;
}) {
  const router = useRouter();
  const [activeTab, setActiveTab] = React.useState<WorkspaceManageTab>("overview");
  const [supportActive, setSupportActive] = React.useState(initialSupportSessionActive);
  const [supportBusy, setSupportBusy] = React.useState(false);

  // Members tab state
  const [membersPage, setMembersPage] = React.useState(initialMembersPage);
  const [memberSearch, setMemberSearch] = React.useState("");
  const [memberRole, setMemberRole] = React.useState<
    "all" | "owner" | "admin" | "member" | "viewer"
  >("all");
  const [memberStatus, setMemberStatus] = React.useState<
    "all" | "active" | "invited" | "suspended"
  >("all");
  const [membersLoading, setMembersLoading] = React.useState(false);
  const [membersError, setMembersError] = React.useState<string | null>(null);
  const [deliveriesByEmail, setDeliveriesByEmail] = React.useState<
    Record<string, InvitationDeliverySummary>
  >({});
  const membersGuardRef = React.useRef(createLatestRequestGuard());

  // Invite Member form state
  const [inviteEmail, setInviteEmail] = React.useState("");
  const [inviteRole, setInviteRole] = React.useState<"admin" | "member" | "viewer">("member");
  const [inviteReason, setInviteReason] = React.useState(
    "Workspace member invitation via Super Admin",
  );
  const [inviteBusy, setInviteBusy] = React.useState(false);

  // Action feedback
  const [feedback, setFeedback] = React.useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [busyMemberId, setBusyMemberId] = React.useState<string | null>(null);

  // Workspace Settings state
  const [editName, setEditName] = React.useState(workspace.name);
  const [editBusinessType, setEditBusinessType] = React.useState(
    workspace.businessType ?? "",
  );
  const [editReason, setEditReason] = React.useState("");
  const [editBusy, setEditBusy] = React.useState(false);

  const [statusReason, setStatusReason] = React.useState("");
  const [statusConfirmed, setStatusConfirmed] = React.useState(false);
  const [statusBusy, setStatusBusy] = React.useState(false);

  // Add Existing User state
  const availableUsers = React.useMemo(
    () =>
      allUsers.filter(
        (u) => !membersPage.items.some((m) => m.userId === u.userId),
      ),
    [allUsers, membersPage.items],
  );
  const [addUserId, setAddUserId] = React.useState(
    availableUsers[0]?.userId ?? "",
  );
  const [addUserRole, setAddUserRole] = React.useState<
    "owner" | "admin" | "member" | "viewer"
  >("member");
  const [addUserReason, setAddUserReason] = React.useState("");
  const [addUserBusy, setAddUserBusy] = React.useState(false);

  // Member confirmation dialog state
  const [memberConfirm, setMemberConfirm] = React.useState<{
    kind: "remove" | "status";
    member: PlatformWorkspaceMemberItem;
    nextStatus?: "active" | "suspended";
  } | null>(null);
  const [memberConfirmReason, setMemberConfirmReason] = React.useState("");
  const [memberConfirmChecked, setMemberConfirmChecked] = React.useState(false);
  const [memberConfirmBusy, setMemberConfirmBusy] = React.useState(false);

  const refreshDeliveries = React.useCallback(async () => {
    const res = await listWorkspaceInvitationDeliveriesAction(workspace.id);
    if (res.status === "success" && res.data) {
      const map: Record<string, InvitationDeliverySummary> = {};
      for (const item of res.data) {
        if (!map[item.normalizedEmail]) {
          map[item.normalizedEmail] = item;
        }
      }
      setDeliveriesByEmail(map);
    }
  }, [workspace.id]);

  React.useEffect(() => {
    let active = true;
    listWorkspaceInvitationDeliveriesAction(workspace.id).then((res) => {
      if (!active) return;
      if (res.status === "success" && res.data) {
        const map: Record<string, InvitationDeliverySummary> = {};
        for (const item of res.data) {
          if (!map[item.normalizedEmail]) {
            map[item.normalizedEmail] = item;
          }
        }
        setDeliveriesByEmail(map);
      }
    });
    return () => {
      active = false;
    };
  }, [workspace.id]);

  const fetchMembers = React.useCallback(
    async (
      nextPage = 1,
      nextSearch = memberSearch,
      nextRole = memberRole,
      nextStatus = memberStatus,
    ) => {
      const reqId = membersGuardRef.current.next();
      setMembersLoading(true);
      setMembersError(null);
      try {
        const params = new URLSearchParams({
          kind: "members",
          workspaceId: workspace.id,
          page: String(nextPage),
          pageSize: "25",
          role: nextRole,
          status: nextStatus,
        });
        if (nextSearch.trim()) {
          params.set("search", nextSearch.trim());
        }
        const res = await fetch(`/api/super-admin/directory?${params.toString()}`, {
          cache: "no-store",
        });
        const payload = (await res.json()) as PlatformPaginatedResult<PlatformWorkspaceMemberItem> & {
          error?: string;
        };
        if (!membersGuardRef.current.isCurrent(reqId)) return;
        if (!res.ok) {
          setMembersError(payload.error ?? "Unable to load workspace members.");
          return;
        }
        setMembersPage(payload);
      } catch {
        if (membersGuardRef.current.isCurrent(reqId)) {
          setMembersError("Unable to load workspace members.");
        }
      } finally {
        if (membersGuardRef.current.isCurrent(reqId)) {
          setMembersLoading(false);
        }
      }
    },
    [memberRole, memberSearch, memberStatus, workspace.id],
  );

  async function handleStartSupportSession(openErpAfter = false) {
    setSupportBusy(true);
    setFeedback(null);
    try {
      const res = await enterPlatformSupportWorkspaceAction({
        workspaceId: workspace.id,
        reason: `Super Admin workspace management for ${workspace.name}`,
      });
      if (res.status !== "success") {
        setFeedback({
          type: "error",
          message: res.message ?? "Unable to start support session.",
        });
        return;
      }
      setSupportActive(true);
      setFeedback({
        type: "success",
        message: res.message ?? "Support session started.",
      });
      if (openErpAfter) {
        router.push("/");
        router.refresh();
      } else {
        router.refresh();
      }
    } catch {
      setFeedback({
        type: "error",
        message: "Unable to start support session.",
      });
    } finally {
      setSupportBusy(false);
    }
  }

  async function handleInviteSubmit(e: React.FormEvent) {
    e.preventDefault();
    setInviteBusy(true);
    setFeedback(null);
    try {
      const res = await inviteWorkspaceMemberInSupportAction({
        workspaceId: workspace.id,
        email: inviteEmail.trim(),
        role: inviteRole,
        reason: inviteReason.trim(),
      });
      setFeedback({
        type: res.status === "success" ? "success" : "error",
        message: res.message ?? "Invitation processed.",
      });
      if (res.status === "success") {
        setInviteEmail("");
        await Promise.all([fetchMembers(1), refreshDeliveries()]);
        router.refresh();
      }
    } catch {
      setFeedback({ type: "error", message: "Unable to send invitation." });
    } finally {
      setInviteBusy(false);
    }
  }

  async function handleResendInvite(email: string) {
    setBusyMemberId(email);
    setFeedback(null);
    try {
      const res = await resendWorkspaceInvitationInSupportAction({
        workspaceId: workspace.id,
        email,
      });
      setFeedback({
        type: res.status === "success" ? "success" : "error",
        message: res.message ?? "Resend attempted.",
      });
      await refreshDeliveries();
    } catch {
      setFeedback({ type: "error", message: "Unable to resend invitation." });
    } finally {
      setBusyMemberId(null);
    }
  }

  async function handleAddExistingUser(e: React.FormEvent) {
    e.preventDefault();
    if (!addUserId || addUserReason.trim().length < 3 || addUserBusy) return;
    setAddUserBusy(true);
    setFeedback(null);
    try {
      const res = await assignWorkspaceMemberAction({
        workspaceId: workspace.id,
        targetUserId: addUserId,
        role: addUserRole,
        status: "active",
        reason: addUserReason.trim(),
      });
      setFeedback({
        type: res.status === "success" ? "success" : "error",
        message: res.message ?? "Member added.",
      });
      if (res.status === "success") {
        setAddUserId("");
        setAddUserReason("");
        await fetchMembers(1);
        router.refresh();
      }
    } catch {
      setFeedback({ type: "error", message: "Unable to add workspace member." });
    } finally {
      setAddUserBusy(false);
    }
  }

  async function handleSaveWorkspaceDetails(e: React.FormEvent) {
    e.preventDefault();
    if (!editName.trim() || editReason.trim().length < 3 || editBusy) return;
    setEditBusy(true);
    setFeedback(null);
    try {
      const res = await updatePlatformWorkspaceAction({
        workspaceId: workspace.id,
        name: editName.trim(),
        businessType: editBusinessType.trim() || null,
        reason: editReason.trim(),
      });
      setFeedback({
        type: res.status === "success" ? "success" : "error",
        message: res.message ?? "Workspace updated.",
      });
      if (res.status === "success") {
        setEditReason("");
        router.refresh();
      }
    } catch {
      setFeedback({ type: "error", message: "Unable to update workspace." });
    } finally {
      setEditBusy(false);
    }
  }

  async function handleMemberConfirmSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (
      !memberConfirm ||
      !memberConfirmChecked ||
      memberConfirmReason.trim().length < 3 ||
      memberConfirmBusy
    ) {
      return;
    }
    setMemberConfirmBusy(true);
    setFeedback(null);
    try {
      const res =
        memberConfirm.kind === "remove"
          ? await removeWorkspaceMemberAction({
              workspaceId: workspace.id,
              targetUserId: memberConfirm.member.userId,
              reason: memberConfirmReason.trim(),
            })
          : await assignWorkspaceMemberAction({
              workspaceId: workspace.id,
              targetUserId: memberConfirm.member.userId,
              role: memberConfirm.member.role as
                | "owner"
                | "admin"
                | "member"
                | "viewer",
              status: memberConfirm.nextStatus ?? "suspended",
              reason: memberConfirmReason.trim(),
            });
      setFeedback({
        type: res.status === "success" ? "success" : "error",
        message: res.message ?? "Member updated.",
      });
      if (res.status === "success") {
        setMemberConfirm(null);
        setMemberConfirmReason("");
        setMemberConfirmChecked(false);
        await fetchMembers(membersPage.page);
        router.refresh();
      }
    } catch {
      setFeedback({ type: "error", message: "Unable to update workspace member." });
    } finally {
      setMemberConfirmBusy(false);
    }
  }

  async function handleChangeMemberStatus(
    m: PlatformWorkspaceMemberItem,
    nextRole: "owner" | "admin" | "member" | "viewer",
    nextStatus: "active" | "invited" | "suspended",
  ) {
    setBusyMemberId(m.userId);
    setFeedback(null);
    try {
      const res = await assignWorkspaceMemberAction({
        workspaceId: workspace.id,
        targetUserId: m.userId,
        role: nextRole,
        status: nextStatus,
        reason: `Updated member role/status to ${nextRole}/${nextStatus}`,
      });
      setFeedback({
        type: res.status === "success" ? "success" : "error",
        message: res.message ?? "Member updated.",
      });
      if (res.status === "success") {
        await fetchMembers(membersPage.page);
        router.refresh();
      }
    } catch {
      setFeedback({ type: "error", message: "Unable to update member." });
    } finally {
      setBusyMemberId(null);
    }
  }

  async function handleToggleWorkspaceStatus() {
    if (!statusConfirmed || statusReason.trim().length < 3) return;
    setStatusBusy(true);
    setFeedback(null);
    const nextStatus = workspace.status === "suspended" ? "active" : "suspended";
    try {
      const res = await setWorkspacePlatformStatusAction({
        workspaceId: workspace.id,
        nextStatus,
        reason: statusReason.trim(),
      });
      setFeedback({
        type: res.status === "success" ? "success" : "error",
        message: res.message ?? "Workspace status updated.",
      });
      if (res.status === "success") {
        setStatusReason("");
        setStatusConfirmed(false);
        router.refresh();
      }
    } catch {
      setFeedback({ type: "error", message: "Unable to update workspace status." });
    } finally {
      setStatusBusy(false);
    }
  }

  const totalPages = Math.max(1, Math.ceil(membersPage.totalCount / membersPage.pageSize));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <Link
            href="/super-admin?tab=workspaces"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Workspace Directory
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <Building2 className="h-5 w-5 text-violet-600" />
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
              {workspace.name}
            </h1>
            <Badge variant={workspace.status === "active" ? "positive" : "negative"}>
              {workspace.status}
            </Badge>
            <Badge variant="outline" className="capitalize">
              {workspace.type}
            </Badge>
          </div>
          <p className="text-xs text-slate-500 font-mono">
            {workspace.id} · Owner:{" "}
            <Link
              href={`/super-admin/users/${workspace.ownerUserId}`}
              className="underline hover:text-slate-800"
            >
              {workspace.ownerName} ({workspace.ownerEmail})
            </Link>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={supportBusy || workspace.status !== "active"}
            onClick={() => void handleStartSupportSession(true)}
          >
            <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
            {supportBusy ? "Opening..." : "Open Workspace ERP"}
          </Button>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap gap-1 border-b border-slate-200 pb-2">
        {(
          [
            { id: "overview", label: "Overview" },
            { id: "members", label: `Members (${workspace.totalMemberCount})` },
            { id: "settings", label: "Settings" },
            { id: "audit", label: "Activity & Audit" },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
              activeTab === tab.id
                ? "bg-violet-600 text-white"
                : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {feedback && (
        <div
          role="status"
          className={`rounded-xl border px-4 py-3 text-xs font-medium ${
            feedback.type === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-900"
          }`}
        >
          {feedback.message}
        </div>
      )}

      {activeTab === "overview" && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardHeader className="pb-1">
              <CardDescription className="text-xs">Total Members</CardDescription>
              <CardTitle className="text-2xl">{workspace.totalMemberCount}</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-slate-500">
              {workspace.activeMemberCount} active · {workspace.invitedMemberCount} invited ·{" "}
              {workspace.suspendedMemberCount} suspended
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-1">
              <CardDescription className="text-xs">Documents &amp; Storage</CardDescription>
              <CardTitle className="text-2xl">
                {formatPlatformStorageBytes(workspace.storageBytes)}
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-slate-500">
              {workspace.documentCount ?? 0} active documents
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-1">
              <CardDescription className="text-xs">Workspace Owner</CardDescription>
              <CardTitle className="text-sm truncate">{workspace.ownerName}</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-slate-500 truncate">
              <Link
                href={`/super-admin/users/${workspace.ownerUserId}`}
                className="text-violet-700 hover:underline"
              >
                {workspace.ownerEmail}
              </Link>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-1">
              <CardDescription className="text-xs">Created</CardDescription>
              <CardTitle className="text-sm">{formatDateTime(workspace.createdAt)}</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-slate-500">
              Updated {formatDateTime(workspace.updatedAt)}
            </CardContent>
          </Card>
        </div>
      )}

      {activeTab === "members" && (
        <div className="space-y-4">
          {!supportActive && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950">
              <span>
                Start a verified support session for <strong>{workspace.name}</strong> to invite, resend, revoke, or update workspace members.
              </span>
              <Button
                type="button"
                size="sm"
                disabled={supportBusy || workspace.status !== "active"}
                onClick={() => void handleStartSupportSession(false)}
              >
                <ShieldCheck className="mr-1.5 h-3.5 w-3.5" />
                {supportBusy ? "Starting..." : "Start Support Session"}
              </Button>
            </div>
          )}

          {/* Add Existing Platform User */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-sm">
                <UserPlus className="h-4 w-4 text-violet-600" />
                Add Existing User to {workspace.name}
              </CardTitle>
              <CardDescription className="text-xs">
                Assign an existing platform user directly with a workspace-scoped role (Owner, Admin, Member, or Viewer).
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={(e) => void handleAddExistingUser(e)}
                className="grid gap-3 sm:grid-cols-4"
              >
                <select
                  value={addUserId}
                  onChange={(e) => setAddUserId(e.target.value)}
                  disabled={availableUsers.length === 0}
                  className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 sm:col-span-2"
                >
                  {availableUsers.length === 0 ? (
                    <option value="">All listed users are already members</option>
                  ) : (
                    availableUsers.map((u) => (
                      <option key={u.userId} value={u.userId}>
                        {u.fullName || u.email} ({u.email})
                      </option>
                    ))
                  )}
                </select>
                <select
                  value={addUserRole}
                  onChange={(e) =>
                    setAddUserRole(
                      e.target.value as "owner" | "admin" | "member" | "viewer",
                    )
                  }
                  className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900"
                >
                  <option value="owner">Owner</option>
                  <option value="admin">Admin</option>
                  <option value="member">Member</option>
                  <option value="viewer">Viewer</option>
                </select>
                <Button
                  type="submit"
                  size="sm"
                  disabled={
                    addUserBusy ||
                    !addUserId ||
                    addUserReason.trim().length < 3
                  }
                >
                  {addUserBusy ? "Adding..." : "Add Member"}
                </Button>
                <Input
                  value={addUserReason}
                  onChange={(e) => setAddUserReason(e.target.value)}
                  placeholder="Audit reason (min 3 characters)"
                  className="h-8 text-xs sm:col-span-4"
                />
              </form>
            </CardContent>
          </Card>

          {/* Invite Member Form: Workspaces -> Manage -> Members -> Invite Member */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-sm">
                <MailPlus className="h-4 w-4 text-violet-600" />
                Invite Member to {workspace.name}
              </CardTitle>
              <CardDescription className="text-xs">
                Assigns a workspace-scoped role only (Admin, Member, or Viewer). Platform Super Admin access is never granted here.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={(e) => void handleInviteSubmit(e)}
                className="grid gap-3 sm:grid-cols-4"
              >
                <Input
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="user@company.com"
                  className="h-9 text-xs sm:col-span-2"
                />
                <select
                  value={inviteRole}
                  onChange={(e) =>
                    setInviteRole(e.target.value as "admin" | "member" | "viewer")
                  }
                  className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900"
                >
                  <option value="admin">Admin</option>
                  <option value="member">Member</option>
                  <option value="viewer">Viewer</option>
                </select>
                <Button
                  type="submit"
                  size="sm"
                  disabled={!supportActive || inviteBusy || !inviteEmail.trim()}
                >
                  {inviteBusy ? "Sending..." : "Send Invitation"}
                </Button>
                <Input
                  value={inviteReason}
                  onChange={(e) => setInviteReason(e.target.value)}
                  placeholder="Audit reason (min 3 characters)"
                  className="h-8 text-xs sm:col-span-4"
                />
              </form>
            </CardContent>
          </Card>

          {/* Members Filter + Table */}
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <CardTitle className="text-sm">
                  Workspace Members ({membersPage.totalCount})
                </CardTitle>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-slate-400" />
                    <Input
                      value={memberSearch}
                      onChange={(e) => {
                        const val = e.target.value;
                        setMemberSearch(val);
                        void fetchMembers(1, val, memberRole, memberStatus);
                      }}
                      placeholder="Search name, email, UUID..."
                      className="h-8 w-52 pl-8 text-xs"
                    />
                  </div>
                  <select
                    value={memberRole}
                    onChange={(e) => {
                      const val = e.target.value as typeof memberRole;
                      setMemberRole(val);
                      void fetchMembers(1, memberSearch, val, memberStatus);
                    }}
                    className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-900"
                  >
                    <option value="all">All roles</option>
                    <option value="owner">Owner</option>
                    <option value="admin">Admin</option>
                    <option value="member">Member</option>
                    <option value="viewer">Viewer</option>
                  </select>
                  <select
                    value={memberStatus}
                    onChange={(e) => {
                      const val = e.target.value as typeof memberStatus;
                      setMemberStatus(val);
                      void fetchMembers(1, memberSearch, memberRole, val);
                    }}
                    className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-900"
                  >
                    <option value="all">All statuses</option>
                    <option value="active">Active</option>
                    <option value="invited">Invited</option>
                    <option value="suspended">Suspended</option>
                  </select>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {membersError ? (
                <p className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                  {membersError}
                </p>
              ) : membersLoading && membersPage.items.length === 0 ? (
                <p className="py-6 text-center text-xs text-slate-500">
                  Loading workspace members...
                </p>
              ) : membersPage.items.length === 0 ? (
                <p className="py-6 text-center text-xs text-slate-500">
                  No members match the current filters.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-2 pr-3 font-semibold">Member</th>
                        <th className="py-2 pr-3 font-semibold">Email</th>
                        <th className="py-2 pr-3 font-semibold">Role</th>
                        <th className="py-2 pr-3 font-semibold">Status</th>
                        <th className="py-2 pr-3 font-semibold">Joined</th>
                        <th className="py-2 text-right font-semibold">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {membersPage.items.map((m) => {
                        const delivery = m.email
                          ? deliveriesByEmail[m.email.toLowerCase()]
                          : undefined;
                        const rowBusy =
                          busyMemberId === m.userId || busyMemberId === m.email;
                        return (
                          <tr key={m.id} className="hover:bg-slate-50/70">
                            <td className="py-2.5 pr-3 font-medium text-slate-900">
                              <Link
                                href={`/super-admin/users/${m.userId}`}
                                className="hover:underline"
                              >
                                {m.fullName}
                              </Link>
                              {m.memberStatus === "invited" &&
                                delivery?.deliveryStatus === "unknown" && (
                                  <div className="text-[11px] text-amber-700">
                                    Previous provider outcome unknown.
                                  </div>
                                )}
                            </td>
                            <td className="py-2.5 pr-3 text-slate-600">{m.email}</td>
                            <td className="py-2.5 pr-3">
                              <select
                                aria-label={`Role for ${m.fullName || m.email}`}
                                value={m.role}
                                disabled={rowBusy}
                                onChange={(e) =>
                                  void handleChangeMemberStatus(
                                    m,
                                    e.target.value as
                                      | "owner"
                                      | "admin"
                                      | "member"
                                      | "viewer",
                                    m.memberStatus as
                                      | "active"
                                      | "invited"
                                      | "suspended",
                                  )
                                }
                                className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-900"
                              >
                                <option value="owner">owner</option>
                                <option value="admin">admin</option>
                                <option value="member">member</option>
                                <option value="viewer">viewer</option>
                              </select>
                            </td>
                            <td className="py-2.5 pr-3">
                              <div className="flex flex-wrap items-center gap-1">
                                <Badge
                                  variant={
                                    m.memberStatus === "active"
                                      ? "positive"
                                      : m.memberStatus === "invited"
                                        ? "warning"
                                        : "negative"
                                  }
                                >
                                  {m.memberStatus}
                                </Badge>
                                {m.memberStatus === "invited" && delivery && (
                                  <Badge variant="neutral">
                                    delivery: {delivery.deliveryStatus}
                                  </Badge>
                                )}
                              </div>
                            </td>
                            <td className="py-2.5 pr-3 text-slate-600">
                              {formatDateTime(m.joinedAt)}
                            </td>
                            <td className="py-2.5 text-right">
                              <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                {m.memberStatus === "invited" && m.email && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={!supportActive || rowBusy}
                                    onClick={() => void handleResendInvite(m.email)}
                                  >
                                    <RefreshCw className="mr-1 h-3 w-3" />
                                    Resend
                                  </Button>
                                )}
                                {m.memberStatus === "active" && m.role !== "owner" && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={rowBusy}
                                    onClick={() => {
                                      setMemberConfirm({
                                        kind: "status",
                                        member: m,
                                        nextStatus: "suspended",
                                      });
                                      setMemberConfirmReason("");
                                      setMemberConfirmChecked(false);
                                    }}
                                  >
                                    Suspend
                                  </Button>
                                )}
                                {m.memberStatus === "suspended" && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={rowBusy}
                                    onClick={() => {
                                      setMemberConfirm({
                                        kind: "status",
                                        member: m,
                                        nextStatus: "active",
                                      });
                                      setMemberConfirmReason("");
                                      setMemberConfirmChecked(false);
                                    }}
                                  >
                                    Reactivate
                                  </Button>
                                )}
                                {m.role !== "owner" && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={rowBusy}
                                    onClick={() => {
                                      setMemberConfirm({
                                        kind: "remove",
                                        member: m,
                                      });
                                      setMemberConfirmReason("");
                                      setMemberConfirmChecked(false);
                                    }}
                                  >
                                    <Trash2 className="mr-1 h-3 w-3" />
                                    {m.memberStatus === "invited" ? "Revoke" : "Remove"}
                                  </Button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="mt-4 flex items-center justify-between text-xs text-slate-600">
                <span>
                  Page {membersPage.page} of {totalPages}
                </span>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={membersLoading || membersPage.page <= 1}
                    onClick={() => void fetchMembers(membersPage.page - 1)}
                  >
                    Previous
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={membersLoading || !membersPage.hasMore}
                    onClick={() => void fetchMembers(membersPage.page + 1)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {activeTab === "settings" && (
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Edit Workspace Details</CardTitle>
              <CardDescription className="text-xs">
                Update workspace name or business category. Workspace type ({workspace.type}) is immutable after creation.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={(e) => void handleSaveWorkspaceDetails(e)}
                className="space-y-3"
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="ws-edit-name"
                      className="mb-1 block text-xs font-medium text-slate-700"
                    >
                      Workspace Name
                    </label>
                    <Input
                      id="ws-edit-name"
                      required
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="h-9 text-xs"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="ws-edit-business-type"
                      className="mb-1 block text-xs font-medium text-slate-700"
                    >
                      Business Category (Optional)
                    </label>
                    <Input
                      id="ws-edit-business-type"
                      value={editBusinessType}
                      onChange={(e) => setEditBusinessType(e.target.value)}
                      placeholder="Wholesale, Manufacturing..."
                      className="h-9 text-xs"
                    />
                  </div>
                </div>
                <Input
                  required
                  minLength={3}
                  value={editReason}
                  onChange={(e) => setEditReason(e.target.value)}
                  placeholder="Audit reason for workspace update (min 3 characters)"
                  className="h-9 text-xs"
                />
                <Button
                  type="submit"
                  size="sm"
                  disabled={
                    editBusy || !editName.trim() || editReason.trim().length < 3
                  }
                >
                  {editBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  Save Workspace Details
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Workspace Operational Status</CardTitle>
              <CardDescription className="text-xs">
                Suspending a workspace blocks tenant mutations and revokes active support sessions while preserving all workspace records and without suspending user accounts globally.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <Input
                value={statusReason}
                onChange={(e) => setStatusReason(e.target.value)}
                placeholder="Mandatory audit reason (min 3 characters)"
                className="h-9 text-xs"
              />
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={statusConfirmed}
                  onChange={(e) => setStatusConfirmed(e.target.checked)}
                />
                I confirm changing status for <strong>{workspace.name}</strong> to{" "}
                <strong>{workspace.status === "suspended" ? "active" : "suspended"}</strong>.
              </label>
              <Button
                type="button"
                size="sm"
                variant={workspace.status === "suspended" ? "default" : "danger"}
                disabled={statusBusy || !statusConfirmed || statusReason.trim().length < 3}
                onClick={() => void handleToggleWorkspaceStatus()}
              >
                {statusBusy
                  ? "Updating..."
                  : workspace.status === "suspended"
                    ? "Reactivate Workspace"
                    : "Suspend Workspace"}
              </Button>
            </CardContent>
          </Card>
        </div>
      )}

      {activeTab === "audit" && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Workspace Audit Events ({initialAuditPage.totalCount})
            </CardTitle>
          </CardHeader>
          <CardContent>
            {initialAuditPage.items.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                No platform audit logs recorded for this workspace yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {initialAuditPage.items.map((log) => (
                  <div key={log.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <div>
                      <span className="font-semibold text-slate-900">{log.action}</span>
                      <span className="mx-1.5 text-slate-400">·</span>
                      <span className="text-slate-600">by {log.actorName}</span>
                      {log.reason && <p className="text-slate-500">{log.reason}</p>}
                    </div>
                    <span className="text-slate-500">{formatDateTime(log.createdAt)}</span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Member Action Confirmation Dialog */}
      <Dialog
        open={Boolean(memberConfirm)}
        onOpenChange={(o) => !o && setMemberConfirm(null)}
      >
        <DialogContent className="max-w-md border-slate-200 bg-white text-slate-900 shadow-xs">
          <DialogHeader>
            <DialogTitle className="text-slate-900">
              {memberConfirm?.kind === "remove"
                ? `Remove ${memberConfirm.member.fullName || memberConfirm.member.email}`
                : memberConfirm?.nextStatus === "suspended"
                  ? `Suspend Membership for ${memberConfirm?.member.fullName || memberConfirm?.member.email}`
                  : `Reactivate Membership for ${memberConfirm?.member.fullName || memberConfirm?.member.email}`}
            </DialogTitle>
            <DialogDescription className="text-slate-500">
              {memberConfirm?.kind === "remove"
                ? "Removes this user from the workspace only. Their global account and other workspaces are unaffected."
                : "Updates membership status in this workspace only and writes an immutable audit log entry."}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleMemberConfirmSubmit(e)} className="space-y-3">
            <div>
              <label
                htmlFor="ws-member-confirm-reason"
                className="mb-1 block text-xs font-medium text-slate-700"
              >
                Audit Reason
              </label>
              <Input
                id="ws-member-confirm-reason"
                required
                minLength={3}
                value={memberConfirmReason}
                onChange={(e) => setMemberConfirmReason(e.target.value)}
                placeholder="Provide reason for audit trail..."
                className="border-slate-200 bg-white text-slate-900"
              />
            </div>
            <label className="flex items-start gap-2 text-xs text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={memberConfirmChecked}
                onChange={(e) => setMemberConfirmChecked(e.target.checked)}
                className="mt-0.5 accent-violet-600"
              />
              <span>
                I confirm this membership change in {workspace.name}.
              </span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setMemberConfirm(null)}
                className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  !memberConfirmChecked ||
                  memberConfirmReason.trim().length < 3 ||
                  memberConfirmBusy
                }
                variant={
                  memberConfirm?.kind === "remove" ||
                  memberConfirm?.nextStatus === "suspended"
                    ? "danger"
                    : "default"
                }
              >
                {memberConfirmBusy && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                Confirm
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
