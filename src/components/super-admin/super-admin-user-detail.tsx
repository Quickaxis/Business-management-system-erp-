"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Building2,
  KeyRound,
  Loader2,
  Mail,
  Plus,
  Save,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserX,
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
  removeWorkspaceMemberAction,
  resendUserAccountInviteAction,
  sendUserPasswordResetAction,
  setUserPlatformAccountStatusAction,
  updatePlatformUserProfileAction,
} from "@/lib/actions/super-admin-actions";
import type {
  PlatformAuditLogRecord,
  PlatformUserDetail,
  PlatformWorkspaceDirectoryItem,
} from "@/lib/super-admin/super-admin-utils";

function formatDateTime(value: string | null | undefined): string {
  if (!value) return "Never";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

type ConfirmActionState =
  | { kind: "account_status"; nextStatus: "active" | "suspended" }
  | { kind: "password_reset" }
  | { kind: "resend_invite" }
  | {
      kind: "membership_status";
      workspaceId: string;
      workspaceName: string;
      role: "owner" | "admin" | "member" | "viewer";
      nextStatus: "active" | "suspended";
    }
  | {
      kind: "remove_membership";
      workspaceId: string;
      workspaceName: string;
    };

export function SuperAdminUserDetail({
  user,
  recentAuditLogs,
  allWorkspaces,
  currentAdminUserId,
}: {
  user: PlatformUserDetail;
  recentAuditLogs: PlatformAuditLogRecord[];
  allWorkspaces: PlatformWorkspaceDirectoryItem[];
  currentAdminUserId: string;
}) {
  const router = useRouter();
  const [feedback, setFeedback] = React.useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Edit profile state
  const [fullName, setFullName] = React.useState(user.fullName);
  const [profileReason, setProfileReason] = React.useState("");
  const [profileBusy, setProfileBusy] = React.useState(false);

  // Add to workspace state
  const availableWorkspaces = React.useMemo(
    () =>
      allWorkspaces.filter(
        (ws) => !user.memberships.some((m) => m.workspaceId === ws.id),
      ),
    [allWorkspaces, user.memberships],
  );
  const [assignWorkspaceId, setAssignWorkspaceId] = React.useState(
    availableWorkspaces[0]?.id ?? "",
  );
  const [assignRole, setAssignRole] = React.useState<
    "owner" | "admin" | "member" | "viewer"
  >("member");
  const [assignReason, setAssignReason] = React.useState("");
  const [assignBusy, setAssignBusy] = React.useState(false);

  const effectiveAssignWorkspaceId =
    assignWorkspaceId &&
    availableWorkspaces.some((ws) => ws.id === assignWorkspaceId)
      ? assignWorkspaceId
      : (availableWorkspaces[0]?.id ?? "");

  // Role change inline busy
  const [roleBusyWorkspaceId, setRoleBusyWorkspaceId] = React.useState<
    string | null
  >(null);

  // Consequential action confirmation dialog
  const [confirmAction, setConfirmAction] =
    React.useState<ConfirmActionState | null>(null);
  const [confirmReason, setConfirmReason] = React.useState("");
  const [confirmChecked, setConfirmChecked] = React.useState(false);
  const [confirmBusy, setConfirmBusy] = React.useState(false);

  const canToggleStatus =
    !user.isPlatformAdmin && user.userId !== currentAdminUserId;

  async function handleProfileSave(e: React.FormEvent) {
    e.preventDefault();
    if (profileBusy || fullName.trim().length < 1 || profileReason.trim().length < 3) {
      return;
    }
    setProfileBusy(true);
    setFeedback(null);
    const res = await updatePlatformUserProfileAction({
      userId: user.userId,
      fullName: fullName.trim(),
      reason: profileReason.trim(),
    });
    setProfileBusy(false);
    setFeedback({
      type: res.status === "success" ? "success" : "error",
      message: res.message ?? "Updated user profile.",
    });
    if (res.status === "success") {
      setProfileReason("");
      router.refresh();
    }
  }

  async function handleAssignWorkspace(e: React.FormEvent) {
    e.preventDefault();
    if (assignBusy || !effectiveAssignWorkspaceId || assignReason.trim().length < 3) {
      return;
    }
    setAssignBusy(true);
    setFeedback(null);
    const res = await assignWorkspaceMemberAction({
      workspaceId: effectiveAssignWorkspaceId,
      targetUserId: user.userId,
      role: assignRole,
      status: "active",
      reason: assignReason.trim(),
    });
    setAssignBusy(false);
    setFeedback({
      type: res.status === "success" ? "success" : "error",
      message: res.message ?? "Added user to workspace.",
    });
    if (res.status === "success") {
      setAssignReason("");
      setAssignWorkspaceId("");
      router.refresh();
    }
  }

  async function handleRoleChange(
    workspaceId: string,
    nextRole: "owner" | "admin" | "member" | "viewer",
    currentStatus: "active" | "invited" | "suspended",
  ) {
    if (roleBusyWorkspaceId) return;
    setRoleBusyWorkspaceId(workspaceId);
    setFeedback(null);
    const res = await assignWorkspaceMemberAction({
      workspaceId,
      targetUserId: user.userId,
      role: nextRole,
      status: currentStatus,
      reason: `Changed workspace role to ${nextRole} from user management page`,
    });
    setRoleBusyWorkspaceId(null);
    setFeedback({
      type: res.status === "success" ? "success" : "error",
      message: res.message ?? "Updated workspace role.",
    });
    if (res.status === "success") {
      router.refresh();
    }
  }

  async function handleConfirmSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!confirmAction || !confirmChecked || confirmReason.trim().length < 3 || confirmBusy) {
      return;
    }
    setConfirmBusy(true);
    setFeedback(null);

    let res: { status: "idle" | "success" | "error"; message?: string };

    if (confirmAction.kind === "account_status") {
      res = await setUserPlatformAccountStatusAction({
        userId: user.userId,
        nextStatus: confirmAction.nextStatus,
        reason: confirmReason.trim(),
      });
    } else if (confirmAction.kind === "password_reset") {
      res = await sendUserPasswordResetAction({
        userId: user.userId,
        reason: confirmReason.trim(),
      });
    } else if (confirmAction.kind === "resend_invite") {
      res = await resendUserAccountInviteAction({
        userId: user.userId,
        reason: confirmReason.trim(),
      });
    } else if (confirmAction.kind === "membership_status") {
      res = await assignWorkspaceMemberAction({
        workspaceId: confirmAction.workspaceId,
        targetUserId: user.userId,
        role: confirmAction.role,
        status: confirmAction.nextStatus,
        reason: confirmReason.trim(),
      });
    } else {
      res = await removeWorkspaceMemberAction({
        workspaceId: confirmAction.workspaceId,
        targetUserId: user.userId,
        reason: confirmReason.trim(),
      });
    }

    setConfirmBusy(false);
    setFeedback({
      type: res.status === "success" ? "success" : "error",
      message: res.message ?? "Action completed.",
    });

    if (res.status === "success") {
      setConfirmAction(null);
      setConfirmReason("");
      setConfirmChecked(false);
      router.refresh();
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <Link
            href="/super-admin?tab=users"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Users Directory
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
              {user.fullName || "Unnamed User"}
            </h1>
            {user.isPlatformAdmin ? (
              <Badge
                variant="outline"
                className="border-violet-300 bg-violet-50 text-violet-700"
              >
                Platform Super Admin
              </Badge>
            ) : (
              <Badge variant="neutral">Standard User</Badge>
            )}
            <Badge
              variant={
                user.accountStatus === "active"
                  ? "positive"
                  : user.accountStatus === "suspended"
                    ? "negative"
                    : "warning"
              }
            >
              {user.accountStatus === "missing_profile"
                ? "missing profile"
                : user.accountStatus}
            </Badge>
          </div>
          <p className="text-xs text-slate-500 font-mono">
            {user.email} · {user.userId}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setConfirmAction({ kind: "password_reset" });
              setConfirmReason("Password reset requested via Super Admin");
              setConfirmChecked(false);
            }}
            className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          >
            <KeyRound className="h-3.5 w-3.5" />
            Send Password Reset
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setConfirmAction({ kind: "resend_invite" });
              setConfirmReason("Resent account invitation / sign-in link");
              setConfirmChecked(false);
            }}
            className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          >
            <Mail className="h-3.5 w-3.5" />
            Resend Invitation
          </Button>
          {canToggleStatus && (
            <Button
              type="button"
              size="sm"
              variant={user.accountStatus === "suspended" ? "default" : "danger"}
              onClick={() => {
                setConfirmAction({
                  kind: "account_status",
                  nextStatus:
                    user.accountStatus === "suspended" ? "active" : "suspended",
                });
                setConfirmReason("");
                setConfirmChecked(false);
              }}
            >
              {user.accountStatus === "suspended" ? (
                <>
                  <UserCheck className="h-3.5 w-3.5" />
                  Reactivate Account
                </>
              ) : (
                <>
                  <UserX className="h-3.5 w-3.5" />
                  Suspend Account
                </>
              )}
            </Button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className={`rounded-xl border px-4 py-3 text-sm ${
            feedback.type === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-900"
          }`}
        >
          {feedback.message}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="border-slate-200 bg-white shadow-xs">
          <CardHeader>
            <CardTitle className="text-base text-slate-900">
              Profile &amp; Account Metadata
            </CardTitle>
            <CardDescription className="text-slate-500">
              Edit user display name and inspect authentication timestamps.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <form onSubmit={handleProfileSave} className="space-y-3 border-b border-slate-200 pb-4">
              <div>
                <label
                  htmlFor="user-edit-full-name"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  Full Name
                </label>
                <Input
                  id="user-edit-full-name"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="border-slate-200 bg-white text-slate-900"
                />
              </div>
              <div>
                <label
                  htmlFor="user-edit-reason"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  Update Reason
                </label>
                <Input
                  id="user-edit-reason"
                  required
                  minLength={3}
                  value={profileReason}
                  onChange={(e) => setProfileReason(e.target.value)}
                  placeholder="Profile correction or onboarding update..."
                  className="border-slate-200 bg-white text-slate-900"
                />
              </div>
              <Button
                type="submit"
                size="sm"
                disabled={
                  profileBusy ||
                  fullName.trim().length < 1 ||
                  profileReason.trim().length < 3
                }
                className="bg-violet-600 text-white hover:bg-violet-700"
              >
                {profileBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                Save Profile
              </Button>
            </form>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between gap-2 border-b border-slate-100 pb-1.5">
                <span className="text-slate-500">Email</span>
                <span className="font-mono text-slate-800">{user.email}</span>
              </div>
              <div className="flex justify-between gap-2 border-b border-slate-100 pb-1.5">
                <span className="text-slate-500">Registered</span>
                <span className="text-slate-800">
                  {formatDateTime(user.createdAt)}
                </span>
              </div>
              <div className="flex justify-between gap-2 border-b border-slate-100 pb-1.5">
                <span className="text-slate-500">Last Login</span>
                <span className="text-slate-800">
                  {formatDateTime(user.lastSignInAt)}
                </span>
              </div>
              <div className="flex justify-between gap-2 border-b border-slate-100 pb-1.5">
                <span className="text-slate-500">Workspaces</span>
                <span className="font-semibold text-slate-900">
                  {user.memberships.length}
                </span>
              </div>
              {user.statusReason && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-amber-900">
                  <span className="font-semibold">Status reason:</span>{" "}
                  {user.statusReason}
                </div>
              )}
              {!canToggleStatus && (
                <div className="flex items-start gap-2 rounded-lg border border-violet-200 bg-violet-50 p-2.5 text-xs text-violet-900">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-violet-700" />
                  <span>
                    Active Platform Super Admins and your own account are protected from accidental suspension.
                  </span>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="border-slate-200 bg-white shadow-xs lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-base text-slate-900">
              Workspace Memberships ({user.memberships.length})
            </CardTitle>
            <CardDescription className="text-slate-500">
              Assign this user to additional workspaces, update workspace-specific roles, or suspend/remove individual memberships without affecting other workspaces.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <form
              onSubmit={handleAssignWorkspace}
              className="grid gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 sm:grid-cols-12"
            >
              <select
                value={effectiveAssignWorkspaceId}
                onChange={(e) => setAssignWorkspaceId(e.target.value)}
                disabled={availableWorkspaces.length === 0}
                className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 sm:col-span-4"
              >
                {availableWorkspaces.length === 0 ? (
                  <option value="">All listed workspaces already assigned</option>
                ) : (
                  availableWorkspaces.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.name} ({ws.type})
                    </option>
                  ))
                )}
              </select>
              <select
                value={assignRole}
                onChange={(e) =>
                  setAssignRole(
                    e.target.value as "owner" | "admin" | "member" | "viewer",
                  )
                }
                className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 sm:col-span-2"
              >
                <option value="owner">Owner</option>
                <option value="admin">Admin</option>
                <option value="member">Member</option>
                <option value="viewer">Viewer</option>
              </select>
              <Input
                value={assignReason}
                onChange={(e) => setAssignReason(e.target.value)}
                placeholder="Assignment reason..."
                className="h-9 border-slate-200 bg-white text-xs text-slate-900 sm:col-span-4"
              />
              <Button
                type="submit"
                size="sm"
                disabled={
                  assignBusy ||
                  !effectiveAssignWorkspaceId ||
                  assignReason.trim().length < 3
                }
                className="h-9 bg-violet-600 text-white hover:bg-violet-700 sm:col-span-2"
              >
                {assignBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
                Add
              </Button>
            </form>

            {user.memberships.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                This user does not belong to any workspace yet.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="py-2 pr-3">Workspace</th>
                      <th className="py-2 pr-3">Role</th>
                      <th className="py-2 pr-3">Membership Status</th>
                      <th className="py-2 pr-3">Joined</th>
                      <th className="py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {user.memberships.map((m) => (
                      <tr key={m.workspaceId}>
                        <td className="py-2.5 pr-3">
                          <Link
                            href={`/super-admin/workspaces/${m.workspaceId}`}
                            className="inline-flex items-center gap-1.5 font-medium text-violet-700 hover:underline"
                          >
                            <Building2 className="h-3.5 w-3.5" />
                            {m.workspaceName}
                          </Link>
                          <div className="text-[11px] text-slate-500">
                            {m.workspaceType} · ws: {m.workspaceStatus}
                          </div>
                        </td>
                        <td className="py-2.5 pr-3">
                          <select
                            aria-label={`Role for ${m.workspaceName}`}
                            value={m.role}
                            disabled={roleBusyWorkspaceId === m.workspaceId}
                            onChange={(e) =>
                              void handleRoleChange(
                                m.workspaceId,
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
                        </td>
                        <td className="py-2.5 pr-3 text-slate-600">
                          {formatDateTime(m.joinedAt)}
                        </td>
                        <td className="py-2.5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setConfirmAction({
                                  kind: "membership_status",
                                  workspaceId: m.workspaceId,
                                  workspaceName: m.workspaceName,
                                  role: m.role as
                                    | "owner"
                                    | "admin"
                                    | "member"
                                    | "viewer",
                                  nextStatus:
                                    m.memberStatus === "suspended"
                                      ? "active"
                                      : "suspended",
                                });
                                setConfirmReason("");
                                setConfirmChecked(false);
                              }}
                              className="h-7 border-slate-200 bg-white px-2 text-[11px] text-slate-700"
                            >
                              {m.memberStatus === "suspended" ? "Reactivate" : "Suspend"}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setConfirmAction({
                                  kind: "remove_membership",
                                  workspaceId: m.workspaceId,
                                  workspaceName: m.workspaceName,
                                });
                                setConfirmReason("");
                                setConfirmChecked(false);
                              }}
                              className="h-7 border-rose-200 bg-white px-2 text-[11px] text-rose-700 hover:bg-rose-50"
                            >
                              <Trash2 className="h-3 w-3" />
                              Remove
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Card className="border-slate-200 bg-white shadow-xs">
        <CardHeader>
          <CardTitle className="text-base text-slate-900">
            Recent Platform Audit Entries
          </CardTitle>
          <CardDescription className="text-slate-500">
            Platform governance actions referencing this account.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {recentAuditLogs.length === 0 ? (
            <p className="text-xs text-slate-500">
              No matching platform audit logs found.
            </p>
          ) : (
            <div className="space-y-2 text-xs">
              {recentAuditLogs.map((log) => (
                <div
                  key={log.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2"
                >
                  <div className="flex items-center gap-2">
                    <ShieldAlert className="h-3.5 w-3.5 text-slate-500" />
                    <span className="font-medium text-slate-900">
                      {log.action}
                    </span>
                    <span className="text-slate-500">
                      by {log.actorName || "System"}
                    </span>
                    {log.reason && (
                      <span className="text-slate-600">· {log.reason}</span>
                    )}
                  </div>
                  <span className="text-slate-500">
                    {formatDateTime(log.createdAt)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Confirmation Dialog */}
      <Dialog
        open={Boolean(confirmAction)}
        onOpenChange={(o) => !o && setConfirmAction(null)}
      >
        <DialogContent className="max-w-md border-slate-200 bg-white text-slate-900 shadow-xs">
          <DialogHeader>
            <DialogTitle className="text-slate-900">
              {confirmAction?.kind === "account_status"
                ? confirmAction.nextStatus === "suspended"
                  ? "Suspend Global User Account"
                  : "Reactivate Global User Account"
                : confirmAction?.kind === "password_reset"
                  ? "Send Password Reset Email"
                  : confirmAction?.kind === "resend_invite"
                    ? "Resend Account Invitation"
                    : confirmAction?.kind === "membership_status"
                      ? `${
                          confirmAction.nextStatus === "suspended"
                            ? "Suspend"
                            : "Reactivate"
                        } Membership in ${confirmAction.workspaceName}`
                      : confirmAction?.kind === "remove_membership"
                        ? `Remove User from ${confirmAction.workspaceName}`
                        : "Confirm Action"}
            </DialogTitle>
            <DialogDescription className="text-slate-500">
              {confirmAction?.kind === "account_status" &&
              confirmAction.nextStatus === "suspended"
                ? "Global suspension blocks access across ALL workspaces and revokes Auth sessions until reactivated."
                : confirmAction?.kind === "remove_membership"
                  ? "Removes this user from the selected workspace only. Their global account and other workspaces remain intact."
                  : "This privileged action is recorded in the immutable platform audit log."}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleConfirmSubmit} className="space-y-3">
            <div>
              <label
                htmlFor="user-confirm-reason"
                className="mb-1 block text-xs font-medium text-slate-700"
              >
                Audit Reason
              </label>
              <Input
                id="user-confirm-reason"
                required
                minLength={3}
                value={confirmReason}
                onChange={(e) => setConfirmReason(e.target.value)}
                placeholder="Provide reason for audit trail..."
                className="border-slate-200 bg-white text-slate-900"
              />
            </div>
            <label className="flex items-start gap-2 text-xs text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={confirmChecked}
                onChange={(e) => setConfirmChecked(e.target.checked)}
                className="mt-0.5 accent-violet-600"
              />
              <span>
                I confirm this administrative action for {user.email}.
              </span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setConfirmAction(null)}
                className="border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  !confirmChecked ||
                  confirmReason.trim().length < 3 ||
                  confirmBusy
                }
                variant={
                  confirmAction?.kind === "remove_membership" ||
                  (confirmAction?.kind === "account_status" &&
                    confirmAction.nextStatus === "suspended")
                    ? "danger"
                    : "default"
                }
              >
                {confirmBusy && (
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
