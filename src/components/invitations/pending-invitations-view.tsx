"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircle, Building2, CheckCircle2, MailCheck, ShieldAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  acceptWorkspaceInvitationAction,
  type PendingWorkspaceInvitation,
} from "@/lib/actions/invitation-actions";

export function PendingInvitationsView({
  initialInvitations,
  initialError,
}: {
  initialInvitations: PendingWorkspaceInvitation[];
  initialError?: string;
}) {
  const router = useRouter();
  const [invitations, setInvitations] = React.useState(initialInvitations);
  const [pendingWorkspaceId, setPendingWorkspaceId] = React.useState<string | null>(null);
  const [feedback, setFeedback] = React.useState<{
    type: "success" | "error";
    message: string;
  } | null>(
    initialError ? { type: "error", message: initialError } : null,
  );

  async function handleAccept(invitation: PendingWorkspaceInvitation) {
    setPendingWorkspaceId(invitation.workspaceId);
    setFeedback(null);

    try {
      const res = await acceptWorkspaceInvitationAction({
        workspaceId: invitation.workspaceId,
      });

      if (res.status === "error") {
        setFeedback({
          type: "error",
          message: res.message ?? "Unable to accept workspace invitation.",
        });
        return;
      }

      setInvitations((prev) =>
        prev.filter((item) => item.workspaceId !== invitation.workspaceId),
      );
      setFeedback({
        type: "success",
        message: res.message ?? `Accepted invitation to ${invitation.workspaceName}.`,
      });
      router.refresh();
    } catch {
      setFeedback({
        type: "error",
        message: "Unable to accept invitation right now. Please try again.",
      });
    } finally {
      setPendingWorkspaceId(null);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Pending Workspace Invitations
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Review and explicitly accept workspace invitations for your verified account.
          </p>
        </div>
        <Link
          href="/"
          className="inline-flex h-9 items-center justify-center rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-700 shadow-xs transition-colors hover:bg-slate-50"
        >
          Back to Dashboard
        </Link>
      </div>

      {feedback && (
        <div
          role="status"
          className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm ${
            feedback.type === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-900"
          }`}
        >
          {feedback.type === "success" ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
          ) : (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          )}
          <div className="flex-1">
            <p>{feedback.message}</p>
            {feedback.type === "success" && (
              <p className="mt-1 text-xs">
                <Link href="/" className="font-semibold underline">
                  Open workspace dashboard
                </Link>
              </p>
            )}
          </div>
        </div>
      )}

      {invitations.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <MailCheck className="h-5 w-5 text-slate-500" />
              No pending invitations
            </CardTitle>
            <CardDescription>
              You do not have any pending workspace invitations at the moment.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Link
              href="/"
              className="inline-flex h-9 items-center justify-center rounded-xl bg-slate-900 px-3.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-slate-800"
            >
              Go to Dashboard
            </Link>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {invitations.map((inv) => {
            const isSuspendedWorkspace = inv.workspaceStatus === "suspended";
            const isUnconfirmed = !inv.emailConfirmed;
            const isSuspendedAccount = inv.accountStatus === "suspended";
            const disabledReason = isSuspendedAccount
              ? "Your account is currently suspended and cannot accept invitations."
              : isUnconfirmed
                ? "Confirm your email address before accepting this invitation."
                : isSuspendedWorkspace
                  ? "This workspace is currently suspended and cannot be joined until reactivated."
                  : null;
            const isSubmitting = pendingWorkspaceId === inv.workspaceId;

            return (
              <Card key={inv.memberId}>
                <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Building2 className="h-4 w-4 text-slate-500" />
                      <span className="font-semibold text-slate-900">
                        {inv.workspaceName}
                      </span>
                      <Badge variant="outline" className="capitalize">
                        Role: {inv.role}
                      </Badge>
                      <Badge
                        variant={isSuspendedWorkspace ? "negative" : "neutral"}
                        className="capitalize"
                      >
                        {inv.workspaceStatus}
                      </Badge>
                    </div>
                    <p className="text-xs text-slate-500">
                      Invited on{" "}
                      {inv.invitedAt
                        ? new Date(inv.invitedAt).toLocaleString("en-IN", {
                            dateStyle: "medium",
                            timeStyle: "short",
                          })
                        : "Recently"}
                    </p>
                    {disabledReason && (
                      <p className="flex items-center gap-1.5 text-xs font-medium text-amber-700">
                        <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                        {disabledReason}
                      </p>
                    )}
                  </div>

                  <div className="shrink-0">
                    <Button
                      type="button"
                      size="sm"
                      disabled={Boolean(disabledReason) || isSubmitting}
                      onClick={() => void handleAccept(inv)}
                    >
                      {isSubmitting ? "Accepting..." : "Accept Invitation"}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
