"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Building2, ShieldAlert, ShieldCheck, UserCheck, UserX } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { setUserPlatformAccountStatusAction } from "@/lib/actions/super-admin-actions";
import type { PlatformAuditLogRecord, PlatformUserDetail } from "@/lib/super-admin/super-admin-utils";

function formatDateTime(value: string | null | undefined): string {
  if (!value) return "Never";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

export function SuperAdminUserDetail({
  user,
  recentAuditLogs,
  currentAdminUserId,
}: {
  user: PlatformUserDetail;
  recentAuditLogs: PlatformAuditLogRecord[];
  currentAdminUserId: string;
}) {
  const router = useRouter();
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const canToggleStatus =
    !user.isPlatformAdmin && user.userId !== currentAdminUserId;

  async function handleToggleUserStatus() {
    if (!canToggleStatus || reason.trim().length < 3) return;
    setBusy(true);
    setFeedback(null);
    const nextStatus = user.accountStatus === "suspended" ? "active" : "suspended";
    try {
      const res = await setUserPlatformAccountStatusAction({
        userId: user.userId,
        nextStatus,
        reason: reason.trim(),
      });
      setFeedback({
        type: res.status === "success" ? "success" : "error",
        message: res.message ?? "Updated user status.",
      });
      if (res.status === "success") {
        setReason("");
        router.refresh();
      }
    } catch {
      setFeedback({ type: "error", message: "Unable to update user status." });
    } finally {
      setBusy(false);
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
              {user.fullName}
            </h1>
            {user.isPlatformAdmin ? (
              <Badge variant="outline" className="border-violet-300 bg-violet-50 text-violet-700">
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

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Account Overview</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Email Confirmed</span>
              <span className="font-medium text-slate-900">
                {user.emailConfirmedAt ? formatDateTime(user.emailConfirmedAt) : "Unconfirmed"}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Created</span>
              <span className="font-medium text-slate-900">{formatDateTime(user.createdAt)}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Last Login</span>
              <span className="font-medium text-slate-900">{formatDateTime(user.lastSignInAt)}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Workspaces</span>
              <span className="font-medium text-slate-900">{user.memberships.length}</span>
            </div>
            {user.statusReason && (
              <div className="border-t border-slate-100 pt-2 text-slate-600">
                <span className="font-medium text-slate-700">Status Reason: </span>
                {user.statusReason}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="md:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm">
              {user.isPlatformAdmin ? (
                <ShieldCheck className="h-4 w-4 text-violet-600" />
              ) : (
                <ShieldAlert className="h-4 w-4 text-slate-500" />
              )}
              Account Status Control
            </CardTitle>
            <CardDescription className="text-xs">
              Platform Super Admin access is managed strictly via <code>platform_admins</code> records, separate from workspace roles.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {!canToggleStatus ? (
              <p className="text-xs text-slate-600">
                {user.isPlatformAdmin
                  ? "Active Platform Super Admins cannot be suspended from the standard user controls."
                  : "You cannot suspend your own account."}
              </p>
            ) : (
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <Input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={
                    user.accountStatus === "suspended"
                      ? "Reason for reactivating account (min 3 chars)"
                      : "Reason for suspending account (min 3 chars)"
                  }
                  className="h-9 text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  variant={user.accountStatus === "suspended" ? "default" : "danger"}
                  disabled={busy || reason.trim().length < 3}
                  onClick={() => void handleToggleUserStatus()}
                >
                  {user.accountStatus === "suspended" ? (
                    <>
                      <UserCheck className="mr-1.5 h-3.5 w-3.5" />
                      {busy ? "Updating..." : "Reactivate Account"}
                    </>
                  ) : (
                    <>
                      <UserX className="mr-1.5 h-3.5 w-3.5" />
                      {busy ? "Updating..." : "Suspend Account"}
                    </>
                  )}
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            Workspace Memberships ({user.memberships.length})
          </CardTitle>
          <CardDescription className="text-xs">
            All workspace associations, roles, membership statuses, and join dates for this account.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {user.memberships.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-500">
              This user does not belong to any workspaces yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3 font-semibold">Workspace</th>
                    <th className="py-2 pr-3 font-semibold">Type</th>
                    <th className="py-2 pr-3 font-semibold">Workspace Status</th>
                    <th className="py-2 pr-3 font-semibold">Role</th>
                    <th className="py-2 pr-3 font-semibold">Membership Status</th>
                    <th className="py-2 pr-3 font-semibold">Joined</th>
                    <th className="py-2 text-right font-semibold">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {user.memberships.map((m) => (
                    <tr key={`${m.workspaceId}-${m.role}`} className="hover:bg-slate-50/70">
                      <td className="py-2.5 pr-3 font-medium text-slate-900">
                        <span className="inline-flex items-center gap-1.5">
                          <Building2 className="h-3.5 w-3.5 text-slate-400" />
                          {m.workspaceName}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3 capitalize text-slate-600">{m.workspaceType}</td>
                      <td className="py-2.5 pr-3">
                        <Badge variant={m.workspaceStatus === "active" ? "positive" : "negative"}>
                          {m.workspaceStatus}
                        </Badge>
                      </td>
                      <td className="py-2.5 pr-3">
                        <Badge variant="outline" className="capitalize">
                          {m.role}
                        </Badge>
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
                        <Link
                          href={`/super-admin/workspaces/${m.workspaceId}`}
                          className="font-semibold text-violet-700 hover:underline"
                        >
                          Manage Workspace
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Recent Audit Events</CardTitle>
        </CardHeader>
        <CardContent>
          {recentAuditLogs.length === 0 ? (
            <p className="py-4 text-center text-xs text-slate-500">
              No platform audit events recorded for this user.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {recentAuditLogs.map((log) => (
                <div key={log.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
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
    </div>
  );
}
