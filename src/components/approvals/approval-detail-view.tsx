"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  FileEdit,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { SchemaPendingNotice } from "@/components/feedback/schema-pending-notice";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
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
import { useWorkspace } from "@/context/workspace-context";
import {
  decideApprovalRequestAction,
  updateAndSubmitDraftApprovalAction,
} from "@/lib/actions/business-actions";
import {
  APPROVAL_OPERATION_LABELS,
  APPROVAL_STATUS_LABELS,
  evaluateMakerCheckerDecisionEligibility,
  type ApprovalRequestStatus,
} from "@/lib/approvals/approval-utils";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import type { ApprovalRequestDetailData } from "@/lib/data/business-queries";
import { formatCurrency } from "@/lib/format";
import { cn } from "@/lib/utils";

function statusVariant(
  status: ApprovalRequestStatus,
): "positive" | "negative" | "warning" | "cancelled" | "outline" {
  switch (status) {
    case "approved":
      return "positive";
    case "rejected":
      return "negative";
    case "pending":
      return "warning";
    case "cancelled":
    case "expired":
      return "cancelled";
    default:
      return "outline";
  }
}

function formatDateTimeIst(iso: string): string {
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

export function ApprovalDetailView({
  data,
  schemaPending = false,
  errorMessage,
}: {
  data: ApprovalRequestDetailData;
  schemaPending?: boolean;
  errorMessage?: string;
}) {
  const router = useRouter();
  const { user, workspaces } = useWorkspace();
  const request = data.request;

  const [comment, setComment] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [rejectOpen, setRejectOpen] = React.useState(false);
  const [rejectReason, setRejectReason] = React.useState("");
  const [rejectError, setRejectError] = React.useState<string | null>(null);

  const [editOpen, setEditOpen] = React.useState(false);
  const [draftSummary, setDraftSummary] = React.useState(
    request?.summary ?? "",
  );
  const [draftAmount, setDraftAmount] = React.useState(
    request?.amount !== null && request?.amount !== undefined
      ? String(request.amount)
      : "",
  );
  const [draftNotes, setDraftNotes] = React.useState(
    typeof request?.payload.notes === "string" ? request.payload.notes : "",
  );

  if (schemaPending) {
    return (
      <div className="space-y-4">
        <Link
          href="/approvals"
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Approval Center
        </Link>
        <SchemaPendingNotice
          moduleName="Approval Request"
          schemaPending
          errorMessage="Approval tables await migration 20261128000015_approval_workflows.sql."
        />
      </div>
    );
  }

  if (errorMessage || !request) {
    return (
      <div className="space-y-4">
        <Link
          href="/approvals"
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Approval Center
        </Link>
        <Card>
          <CardContent className="py-12 text-center space-y-2">
            <ShieldAlert className="mx-auto h-7 w-7 text-[var(--muted-foreground)]" />
            <div className="text-sm font-semibold">
              {errorMessage ?? "Approval request not found or inaccessible."}
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  const authorizedIds = workspaces.map((w) => w.id);
  const existingVoteActors = (request.decisions ?? [])
    .filter((d) => d.decision === "approved" || d.decision === "rejected")
    .map((d) => d.actorUserId);

  const approveCheck = evaluateMakerCheckerDecisionEligibility({
    requestWorkspaceId: request.workspaceId,
    requesterUserId: request.requesterUserId,
    requestStatus: request.status,
    requiredApprovals: request.requiredApprovals,
    eligibleRoles: request.policySnapshot.eligibleRoles ?? ["owner", "admin"],
    actorUserId: user.id,
    actorAuthorizedWorkspaceIds: authorizedIds,
    actorRoleInWorkspace: data.actorRole,
    existingDecisionActors: existingVoteActors,
    decision: "approved",
  });

  const canCancel =
    (request.status === "pending" || request.status === "draft") &&
    (request.requesterUserId === user.id ||
      data.actorRole === "owner" ||
      data.actorRole === "admin");

  const canEditDraft =
    request.status === "draft" && request.requesterUserId === user.id;

  const executedHref =
    request.status === "approved" && request.executedEntityId
      ? request.executedEntityType === "transaction"
        ? `/money/${request.executedEntityId}`
        : `/budgets/${request.executedEntityId}`
      : null;

  async function handleDecision(
    decision: "approved" | "rejected" | "cancelled",
    reasonText?: string,
  ) {
    if (!request || busy) return;
    setBusy(true);
    setFeedback(null);
    setRejectError(null);

    const res = await decideApprovalRequestAction({
      requestId: request.id,
      decision,
      comment: reasonText?.trim() || undefined,
    });

    setBusy(false);
    if (res.status === "error" || !res.data) {
      if (decision === "rejected") {
        setRejectError(res.message ?? "Unable to reject request.");
      } else {
        setFeedback({
          type: "error",
          text: res.message ?? "Unable to record decision.",
        });
      }
      return;
    }

    setRejectOpen(false);
    setRejectReason("");
    setComment("");
    invalidateModulesForDomain("approval");
    invalidateModulesForDomain("transaction");
    invalidateModulesForDomain("budget");
    window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
    setFeedback({
      type: "success",
      text: res.message ?? "Decision recorded.",
    });
    router.refresh();
  }

  async function handleDraftUpdate(submitNow: boolean) {
    if (!request || busy) return;
    setBusy(true);
    setFeedback(null);
    const nextPayload = {
      ...request.payload,
      amount: Number(draftAmount),
      notes: draftNotes.trim() || null,
      ...(request.operationType === "money_out"
        ? { purpose: draftSummary.trim() }
        : { name: draftSummary.trim() }),
    };

    const res = await updateAndSubmitDraftApprovalAction({
      requestId: request.id,
      summary: draftSummary.trim(),
      amount: Number(draftAmount),
      payload: nextPayload,
      submitNow,
    });

    setBusy(false);
    if (res.status === "error") {
      setFeedback({
        type: "error",
        text: res.message ?? "Unable to update draft.",
      });
      return;
    }
    setEditOpen(false);
    invalidateModulesForDomain("approval");
    window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
    setFeedback({
      type: "success",
      text: res.message ?? "Draft updated.",
    });
    router.refresh();
  }

  const p = request.payload;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/approvals"
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Approval Center
        </Link>
        {executedHref && (
          <Link
            href={executedHref}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Open Executed{" "}
            {request.executedEntityType === "transaction"
              ? "Transaction"
              : "Budget"}
          </Link>
        )}
      </div>

      {feedback && (
        <div
          className={cn(
            "flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs",
            feedback.type === "success"
              ? "border-[var(--money-in-border)] bg-[var(--money-in-bg)] text-[var(--money-in-text)]"
              : "border-[var(--money-out-border)] bg-[var(--money-out-bg)] text-[var(--money-out-text)]",
          )}
        >
          {feedback.type === "success" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <ShieldAlert className="h-4 w-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Header Card */}
      <Card>
        <CardHeader className="border-b border-[var(--border)]">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="font-mono">
                  {request.requestNumber}
                </Badge>
                <Badge variant={statusVariant(request.status)}>
                  {APPROVAL_STATUS_LABELS[request.status]}
                </Badge>
                <Badge variant="outline">
                  {APPROVAL_OPERATION_LABELS[request.operationType]}
                </Badge>
                <Badge variant="outline">{request.workspaceName}</Badge>
              </div>
              <CardTitle className="text-xl">{request.summary}</CardTitle>
              <CardDescription>
                Submitted by{" "}
                <span className="font-medium text-[var(--foreground)]">
                  {request.requesterName}
                </span>{" "}
                on {formatDateTimeIst(request.createdAt)} IST
              </CardDescription>
            </div>
            {request.amount !== null && (
              <div className="text-right">
                <div className="text-xs text-[var(--muted-foreground)]">
                  Requested Amount
                </div>
                <div className="text-2xl font-bold tabular-nums text-[var(--foreground)]">
                  {formatCurrency(request.amount)}
                </div>
              </div>
            )}
          </div>
        </CardHeader>

        <CardContent className="pt-4 space-y-4">
          {request.status === "pending" && !approveCheck.allowed && (
            <div className="rounded-xl border border-[var(--pending-border)] bg-[var(--pending-bg)] px-3.5 py-2.5 text-xs text-[var(--pending-text)]">
              <span className="font-semibold">Decision locked for your session:</span>{" "}
              {approveCheck.reason}
              {data.activeMembersCount < 2 &&
                " This workspace currently has only 1 active member."}
            </div>
          )}

          {request.decisionReason && (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3 text-xs">
              <div className="font-semibold text-[var(--foreground)]">
                Latest Decision Note
              </div>
              <p className="mt-1 text-[var(--muted-foreground)]">
                {request.decisionReason}
              </p>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-[var(--muted-foreground)]">
              Progress:{" "}
              <span className="font-semibold text-[var(--foreground)]">
                {request.approvalsCount} / {request.requiredApprovals} approvals
              </span>{" "}
              · Policy v{request.policyVersion}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {approveCheck.allowed && (
                <>
                  <Input
                    value={comment}
                    onChange={(e) => setComment(e.target.value)}
                    placeholder="Optional approval comment..."
                    className="h-8 w-56"
                  />
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleDecision("approved", comment)}
                  >
                    {busy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    )}
                    Approve Request
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setRejectOpen(true)}
                    className="border-[var(--money-out-border)] text-[var(--money-out-text)]"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    Reject
                  </Button>
                </>
              )}

              {canEditDraft && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setEditOpen(true)}
                >
                  <FileEdit className="h-3.5 w-3.5" />
                  Edit / Submit Draft
                </Button>
              )}

              {canCancel && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void handleDecision("cancelled")}
                >
                  Cancel Request
                </Button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Immutable Request Payload Preview */}
        <Card>
          <CardHeader className="border-b border-[var(--border)]">
            <CardTitle className="text-base">
              Captured Operation Payload
            </CardTitle>
            <CardDescription>
              Locked at submission so no parameters can drift before execution.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4 space-y-2.5 text-xs">
            {request.operationType === "money_out" ? (
              <>
                <PayloadRow
                  label="Recipient"
                  value={data.personName ?? "General expense (no contact)"}
                />
                <PayloadRow
                  label="Category"
                  value={String(p.category ?? "General")}
                />
                <PayloadRow
                  label="Payment Method"
                  value={String(p.paymentMethod ?? "upi")
                    .replace("_", " ")
                    .toUpperCase()}
                />
                <PayloadRow
                  label="Transaction Date"
                  value={
                    typeof p.transactionDate === "string"
                      ? formatDateTimeIst(p.transactionDate)
                      : "Today"
                  }
                />
                <PayloadRow
                  label="Project"
                  value={data.projectName ?? "None"}
                />
                <PayloadRow
                  label="Obligation"
                  value={data.obligationTitle ?? "None"}
                />
                {p.referenceNumber ? (
                  <PayloadRow
                    label="Reference"
                    value={String(p.referenceNumber)}
                  />
                ) : null}
                {p.notes ? (
                  <PayloadRow label="Notes" value={String(p.notes)} />
                ) : null}
              </>
            ) : (
              <>
                <PayloadRow label="Budget Name" value={String(p.name ?? request.summary)} />
                <PayloadRow
                  label="Scope"
                  value={`${String(p.scopeType ?? "overall")} ${
                    p.category
                      ? `(${String(p.category)})`
                      : data.projectName
                        ? `(${data.projectName})`
                        : ""
                  }`}
                />
                {p.previousAmount !== undefined && (
                  <PayloadRow
                    label="Previous Allocation"
                    value={formatCurrency(Number(p.previousAmount))}
                  />
                )}
                <PayloadRow
                  label="Requested Allocation"
                  value={formatCurrency(Number(p.amount ?? request.amount ?? 0))}
                />
                <PayloadRow
                  label="Period"
                  value={`${String(p.periodType ?? "monthly")} (${String(
                    p.startDate ?? "",
                  )} → ${String(p.endDate ?? "")})`}
                />
                {p.notes ? (
                  <PayloadRow label="Notes" value={String(p.notes)} />
                ) : null}
              </>
            )}
          </CardContent>
        </Card>

        {/* Policy Snapshot & Timeline */}
        <Card>
          <CardHeader className="border-b border-[var(--border)]">
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldCheck className="h-4 w-4 text-[var(--primary)]" />
              <span>Decision Timeline & Policy Snapshot</span>
            </CardTitle>
            <CardDescription>
              Eligible roles snapshot:{" "}
              {(request.policySnapshot.eligibleRoles ?? ["owner", "admin"]).join(
                ", ",
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4 space-y-3">
            {(request.decisions ?? []).length === 0 ? (
              <div className="py-4 text-center text-xs text-[var(--muted-foreground)]">
                No decision entries recorded yet.
              </div>
            ) : (
              (request.decisions ?? []).map((step) => (
                <div
                  key={step.id}
                  className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--foreground)]">
                      {step.actorName}{" "}
                      <span className="font-normal text-[var(--muted-foreground)]">
                        ({step.actorRole})
                      </span>
                    </span>
                    <Badge
                      variant={
                        step.decision === "approved"
                          ? "positive"
                          : step.decision === "rejected"
                            ? "negative"
                            : "outline"
                      }
                    >
                      {step.decision.replace("_", " ")}
                    </Badge>
                  </div>
                  {step.comment && (
                    <p className="text-[var(--foreground)]">{step.comment}</p>
                  )}
                  <div className="text-[10px] text-[var(--muted-foreground)]">
                    {formatDateTimeIst(step.createdAt)} IST
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* Reject Dialog */}
      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Reject {request.requestNumber}</DialogTitle>
            <DialogDescription>
              Provide a clear rejection reason (minimum 3 characters). Rejected requests cannot execute in the ledger.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Reason for rejection..."
            />
            {rejectError && (
              <div className="text-xs text-[var(--money-out-text)]">
                {rejectError}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setRejectOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={busy || rejectReason.trim().length < 3}
                onClick={() => void handleDecision("rejected", rejectReason)}
                className="bg-[var(--money-out-accent)] text-white"
              >
                Confirm Rejection
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Edit Draft Dialog */}
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Edit Draft {request.requestNumber}</DialogTitle>
            <DialogDescription>
              Revise draft parameters and submit into the approval workflow.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label
                htmlFor="detail-draft-summary"
                className="mb-1 block text-xs font-medium"
              >
                Summary
              </label>
              <Input
                id="detail-draft-summary"
                value={draftSummary}
                onChange={(e) => setDraftSummary(e.target.value)}
              />
            </div>
            <div>
              <label
                htmlFor="detail-draft-amount"
                className="mb-1 block text-xs font-medium"
              >
                Amount (₹)
              </label>
              <Input
                id="detail-draft-amount"
                type="number"
                min="1"
                step="0.01"
                value={draftAmount}
                onChange={(e) => setDraftAmount(e.target.value)}
              />
            </div>
            <div>
              <label
                htmlFor="detail-draft-notes"
                className="mb-1 block text-xs font-medium"
              >
                Notes
              </label>
              <Input
                id="detail-draft-notes"
                value={draftNotes}
                onChange={(e) => setDraftNotes(e.target.value)}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void handleDraftUpdate(false)}
              >
                Save Draft
              </Button>
              <Button
                type="button"
                disabled={busy}
                onClick={() => void handleDraftUpdate(true)}
              >
                Submit for Approval
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PayloadRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-[var(--border)]/60 pb-2 last:border-b-0 last:pb-0">
      <span className="text-[var(--muted-foreground)] shrink-0">{label}</span>
      <span className="text-right font-medium text-[var(--foreground)] break-words">
        {value}
      </span>
    </div>
  );
}
