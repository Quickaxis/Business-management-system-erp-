"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  FileEdit,
  Loader2,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import {
  BackgroundSyncBanner,
  ModuleCacheSync,
  useCachedModuleSnapshot,
} from "@/components/cache/module-cache-bridge";
import { SchemaPendingNotice } from "@/components/feedback/schema-pending-notice";
import { InlineRoutePendingState } from "@/components/feedback/status-states";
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
  saveMoneyOutApprovalDraftAction,
  updateAndSubmitDraftApprovalAction,
} from "@/lib/actions/business-actions";
import {
  APPROVAL_OPERATION_LABELS,
  APPROVAL_STATUS_LABELS,
  evaluateMakerCheckerDecisionEligibility,
  type ApprovalOperationType,
  type ApprovalRequestStatus,
} from "@/lib/approvals/approval-utils";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import type { ApprovalsCenterData } from "@/lib/data/business-queries";
import { formatCurrency } from "@/lib/format";
import {
  MODULE_ICON_TONES,
  SELECT_CONTROL_CLASS,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import {
  MONEY_OUT_CATEGORY_GROUPS,
  PAYMENT_METHODS,
} from "@/lib/validation/business-constants";
import type { ApprovalRequestRecord, PaymentMethod } from "@/types/workspace";

type ApprovalTabKey =
  | "pending_me"
  | "my_requests"
  | "all_pending"
  | "approved"
  | "rejected"
  | "cancelled"
  | "draft";

function getStatusBadgeVariant(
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

function formatDateTime(iso: string): string {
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

const MONEY_OUT_CATEGORIES = MONEY_OUT_CATEGORY_GROUPS.flatMap((g) => g.items);

export function ApprovalsManager({
  initialData,
  schemaPending = false,
  errorMessage,
}: {
  initialData: ApprovalsCenterData;
  schemaPending?: boolean;
  errorMessage?: string;
}) {
  const router = useRouter();
  const { user, activeWorkspace, workspaces } = useWorkspace();

  const [requests, setRequests] = React.useState<ApprovalRequestRecord[]>(
    initialData.requests,
  );
  const [prevInitialRequests, setPrevInitialRequests] = React.useState(
    initialData.requests,
  );
  if (prevInitialRequests !== initialData.requests) {
    setPrevInitialRequests(initialData.requests);
    setRequests(initialData.requests);
  }

  const realWorkspaces = React.useMemo(
    () => workspaces.filter((w) => w.kind !== "consolidated"),
    [workspaces],
  );
  const authorizedIds = React.useMemo(
    () => workspaces.map((w) => w.id),
    [workspaces],
  );

  const scopedRequests = React.useMemo(() => {
    if (activeWorkspace.kind === "consolidated") return requests;
    return requests.filter((r) => r.workspaceId === activeWorkspace.id);
  }, [requests, activeWorkspace]);

  const isEligibleForMe = React.useCallback(
    (req: ApprovalRequestRecord) => {
      const role = initialData.rolesByWorkspace[req.workspaceId] ?? null;
      const voteActors = (req.decisions ?? [])
        .filter((d) => d.decision === "approved" || d.decision === "rejected")
        .map((d) => d.actorUserId);
      return evaluateMakerCheckerDecisionEligibility({
        requestWorkspaceId: req.workspaceId,
        requesterUserId: req.requesterUserId,
        requestStatus: req.status,
        requiredApprovals: req.requiredApprovals,
        eligibleRoles: req.policySnapshot.eligibleRoles ?? ["owner", "admin"],
        actorUserId: user.id,
        actorAuthorizedWorkspaceIds: authorizedIds,
        actorRoleInWorkspace: role,
        existingDecisionActors: voteActors,
        decision: "approved",
      }).allowed;
    },
    [initialData.rolesByWorkspace, user.id, authorizedIds],
  );

  const pendingForMeList = React.useMemo(
    () => scopedRequests.filter(isEligibleForMe),
    [scopedRequests, isEligibleForMe],
  );

  const [activeTab, setActiveTab] = React.useState<ApprovalTabKey>(() =>
    pendingForMeList.length > 0 ? "pending_me" : "my_requests",
  );
  const [search, setSearch] = React.useState("");
  const [opFilter, setOpFilter] = React.useState<"all" | ApprovalOperationType>(
    "all",
  );

  const [actionBusyId, setActionBusyId] = React.useState<string | null>(null);
  const [banner, setBanner] = React.useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Reject reason modal state
  const [rejectTarget, setRejectTarget] =
    React.useState<ApprovalRequestRecord | null>(null);
  const [rejectReason, setRejectReason] = React.useState("");
  const [rejectError, setRejectError] = React.useState<string | null>(null);

  // Approve confirmation modal state
  const [approveTarget, setApproveTarget] =
    React.useState<ApprovalRequestRecord | null>(null);
  const [approveComment, setApproveComment] = React.useState("");

  // New Draft Money Out modal state
  const [draftModalOpen, setDraftModalOpen] = React.useState(false);
  const [draftWorkspaceId, setDraftWorkspaceId] = React.useState<string>(() =>
    activeWorkspace.kind !== "consolidated"
      ? activeWorkspace.id
      : realWorkspaces[0]?.id ?? "",
  );
  const [draftAmount, setDraftAmount] = React.useState("");
  const [draftPurpose, setDraftPurpose] = React.useState("");
  const [draftCategory, setDraftCategory] = React.useState("Vendor Payment");
  const [draftMethod, setDraftMethod] = React.useState<PaymentMethod>("upi");
  const [draftNotes, setDraftNotes] = React.useState("");
  const [savingNewDraft, setSavingNewDraft] = React.useState(false);
  const [newDraftError, setNewDraftError] = React.useState<string | null>(null);

  // Edit Existing Draft Modal
  const [editDraftTarget, setEditDraftTarget] =
    React.useState<ApprovalRequestRecord | null>(null);
  const [editDraftSummary, setEditDraftSummary] = React.useState("");
  const [editDraftAmount, setEditDraftAmount] = React.useState("");
  const [editDraftNotes, setEditDraftNotes] = React.useState("");
  const [editDraftError, setEditDraftError] = React.useState<string | null>(
    null,
  );
  const [savingEditDraft, setSavingEditDraft] = React.useState(false);

  const counts = React.useMemo(
    () => ({
      pending_me: pendingForMeList.length,
      my_requests: scopedRequests.filter((r) => r.requesterUserId === user.id)
        .length,
      all_pending: scopedRequests.filter((r) => r.status === "pending").length,
      approved: scopedRequests.filter((r) => r.status === "approved").length,
      rejected: scopedRequests.filter((r) => r.status === "rejected").length,
      cancelled: scopedRequests.filter(
        (r) => r.status === "cancelled" || r.status === "expired",
      ).length,
      draft: scopedRequests.filter((r) => r.status === "draft").length,
    }),
    [scopedRequests, pendingForMeList.length, user.id],
  );

  const visibleRequests = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return scopedRequests.filter((req) => {
      if (activeTab === "pending_me" && !isEligibleForMe(req)) return false;
      if (activeTab === "my_requests" && req.requesterUserId !== user.id)
        return false;
      if (activeTab === "all_pending" && req.status !== "pending") return false;
      if (activeTab === "approved" && req.status !== "approved") return false;
      if (activeTab === "rejected" && req.status !== "rejected") return false;
      if (
        activeTab === "cancelled" &&
        req.status !== "cancelled" &&
        req.status !== "expired"
      )
        return false;
      if (activeTab === "draft" && req.status !== "draft") return false;

      if (opFilter !== "all" && req.operationType !== opFilter) return false;
      if (q) {
        const hay =
          `${req.requestNumber} ${req.summary} ${req.requesterName} ${req.workspaceName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [scopedRequests, activeTab, opFilter, search, isEligibleForMe, user.id]);

  async function submitDecision(
    req: ApprovalRequestRecord,
    decision: "approved" | "rejected" | "cancelled",
    comment?: string,
  ) {
    if (actionBusyId) return;
    setActionBusyId(req.id);
    setBanner(null);

    const res = await decideApprovalRequestAction({
      requestId: req.id,
      decision,
      comment: comment?.trim() || undefined,
    });

    setActionBusyId(null);
    if (res.status === "error" || !res.data) {
      if (decision === "rejected") {
        setRejectError(res.message ?? "Unable to reject request.");
      } else {
        setBanner({
          type: "error",
          text: res.message ?? "Unable to process decision.",
        });
      }
      return;
    }

    setApproveTarget(null);
    setApproveComment("");
    setRejectTarget(null);
    setRejectReason("");
    setRejectError(null);

    setRequests((prev) =>
      prev.map((item) =>
        item.id === req.id
          ? {
            ...item,
            status: res.data!.status as ApprovalRequestStatus,
            approvalsCount: res.data!.approvalsCount ?? item.approvalsCount,
            executedEntityType:
              res.data!.executedEntityType ?? item.executedEntityType,
            executedEntityId:
              res.data!.executedEntityId ?? item.executedEntityId,
            decisionReason: comment?.trim() ?? item.decisionReason,
          }
          : item,
      ),
    );

    invalidateModulesForDomain("approval");
    invalidateModulesForDomain("transaction");
    invalidateModulesForDomain("budget");
    window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
    setBanner({
      type: "success",
      text: res.message ?? "Decision recorded.",
    });
    router.refresh();
  }

  async function handleCreateDraft(e: React.FormEvent) {
    e.preventDefault();
    if (savingNewDraft) return;
    setNewDraftError(null);
    setSavingNewDraft(true);

    const res = await saveMoneyOutApprovalDraftAction({
      workspaceId: draftWorkspaceId,
      direction: "out",
      amount: Number(draftAmount),
      transactionDate: new Date().toISOString().slice(0, 10),
      purpose: draftPurpose.trim(),
      category: draftCategory,
      paymentMethod: draftMethod,
      status: "recorded",
      notes: draftNotes.trim() || undefined,
    });

    setSavingNewDraft(false);
    if (res.status === "error" || !res.data) {
      setNewDraftError(res.message ?? "Unable to save draft request.");
      return;
    }

    setDraftModalOpen(false);
    setDraftAmount("");
    setDraftPurpose("");
    setDraftNotes("");
    setActiveTab("draft");
    setBanner({
      type: "success",
      text: res.message ?? `Saved draft ${res.data.requestNumber}.`,
    });
    invalidateModulesForDomain("approval");
    router.refresh();
  }

  async function handleSaveEditDraft(submitNow: boolean) {
    if (!editDraftTarget || savingEditDraft) return;
    setEditDraftError(null);
    setSavingEditDraft(true);

    const nextPayload = {
      ...editDraftTarget.payload,
      amount: Number(editDraftAmount),
      notes: editDraftNotes.trim() || null,
      ...(editDraftTarget.operationType === "money_out"
        ? { purpose: editDraftSummary.trim() }
        : { name: editDraftSummary.trim() }),
    };

    const res = await updateAndSubmitDraftApprovalAction({
      requestId: editDraftTarget.id,
      summary: editDraftSummary.trim(),
      amount: Number(editDraftAmount),
      payload: nextPayload,
      submitNow,
    });

    setSavingEditDraft(false);
    if (res.status === "error" || !res.data) {
      setEditDraftError(res.message ?? "Unable to update draft request.");
      return;
    }

    setEditDraftTarget(null);
    setBanner({
      type: "success",
      text: res.message ?? "Draft updated.",
    });
    invalidateModulesForDomain("approval");
    window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
    router.refresh();
  }

  const canConfigureAnyPolicy = Object.values(
    initialData.rolesByWorkspace,
  ).some((r) => r === "owner" || r === "admin");

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div
            className={cn(
              "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl",
              MODULE_ICON_TONES.approvals,
            )}
          >
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-[var(--foreground)]">
              Approval Center
            </h1>
            <p className="text-xs text-[var(--muted-foreground)]">
              Maker-checker review queue for Money Out payments & budget governance ({activeWorkspace.name})
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canConfigureAnyPolicy && (
            <Link
              href="/settings?tab=approvals"
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              Configure Policies
            </Link>
          )}
          <Button
            type="button"
            size="sm"
            disabled={schemaPending || realWorkspaces.length === 0}
            onClick={() => {
              setNewDraftError(null);
              setDraftModalOpen(true);
            }}
          >
            <Plus className="h-3.5 w-3.5" />
            New Payment Draft
          </Button>
        </div>
      </div>

      {schemaPending && (
        <SchemaPendingNotice
          moduleName="Approval Center"
          schemaPending
          errorMessage="Approval tables are not yet created in Supabase. Apply migration 20261128000015_approval_workflows.sql to activate approval workflows."
        />
      )}

      {errorMessage && (
        <div className="rounded-xl border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3.5 py-2.5 text-xs text-[var(--money-out-text)]">
          {errorMessage}
        </div>
      )}

      {banner && (
        <div
          className={cn(
            "flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs",
            banner.type === "success"
              ? "border-[var(--money-in-border)] bg-[var(--money-in-bg)] text-[var(--money-in-text)]"
              : "border-[var(--money-out-border)] bg-[var(--money-out-bg)] text-[var(--money-out-text)]",
          )}
        >
          {banner.type === "success" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <ShieldAlert className="h-4 w-4 shrink-0" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      {/* Filter & Tabs Card */}
      <Card>
        <CardContent className="pt-4 space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: "pending_me", label: "Pending My Approval" },
                { id: "my_requests", label: "My Requests" },
                { id: "all_pending", label: "All Pending" },
                { id: "approved", label: "Approved" },
                { id: "rejected", label: "Rejected" },
                { id: "cancelled", label: "Cancelled" },
                { id: "draft", label: "Drafts" },
              ] as { id: ApprovalTabKey; label: string }[]
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                    active
                      ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] hover:bg-[var(--surface-subtle)]",
                  )}
                >
                  <span>{tab.label}</span>
                  <span
                    className={cn(
                      "rounded-full px-1.5 py-0.2 text-[10px] tabular-nums",
                      active
                        ? "bg-white/20 text-white"
                        : "bg-[var(--surface-subtle)] text-[var(--muted-foreground)]",
                    )}
                  >
                    {counts[tab.id]}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by request #, purpose, or requester..."
                className="pl-8"
              />
            </div>
            <select
              value={opFilter}
              onChange={(e) =>
                setOpFilter(e.target.value as "all" | ApprovalOperationType)
              }
              className={cn(SELECT_CONTROL_CLASS, "sm:w-52")}
            >
              <option value="all">All Operation Types</option>
              <option value="money_out">Money Out Payments</option>
              <option value="budget_create">Budget Creations</option>
              <option value="budget_update">Budget Amendments</option>
            </select>
          </div>
        </CardContent>
      </Card>

      {/* Queue List */}
      {visibleRequests.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center space-y-2">
            <Clock className="mx-auto h-7 w-7 text-[var(--muted-foreground)]" />
            <div className="text-sm font-semibold text-[var(--foreground)]">
              No requests in this view
            </div>
            <p className="text-xs text-[var(--muted-foreground)]">
              Submitted Money Out or Budget changes that match active workspace approval policies appear here automatically.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {visibleRequests.map((req) => {
            const eligibleToReview = isEligibleForMe(req);
            const myRole = initialData.rolesByWorkspace[req.workspaceId];
            const canCancel =
              (req.status === "pending" || req.status === "draft") &&
              (req.requesterUserId === user.id ||
                myRole === "owner" ||
                myRole === "admin");
            const canEditDraft =
              req.status === "draft" && req.requesterUserId === user.id;

            const executedHref =
              req.status === "approved" && req.executedEntityId
                ? req.executedEntityType === "transaction"
                  ? `/money/${req.executedEntityId}`
                  : `/budgets/${req.executedEntityId}`
                : null;

            return (
              <Card key={req.id}>
                <CardHeader className="pb-2">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {req.requestNumber}
                        </Badge>
                        <Badge variant={getStatusBadgeVariant(req.status)}>
                          {APPROVAL_STATUS_LABELS[req.status]}
                        </Badge>
                        <Badge variant="outline">
                          {APPROVAL_OPERATION_LABELS[req.operationType]}
                        </Badge>
                        {activeWorkspace.kind === "consolidated" && (
                          <Badge variant="outline">{req.workspaceName}</Badge>
                        )}
                      </div>
                      <CardTitle className="text-base truncate">
                        <Link
                          href={`/approvals/${req.id}`}
                          className="hover:underline underline-offset-2"
                        >
                          {req.summary}
                        </Link>
                      </CardTitle>
                      <CardDescription>
                        Requested by{" "}
                        <span className="font-medium text-[var(--foreground)]">
                          {req.requesterName}
                        </span>{" "}
                        · {formatDateTime(req.createdAt)} · Policy v{req.policyVersion} (
                        {req.approvalsCount}/{req.requiredApprovals} approvals)
                      </CardDescription>
                    </div>

                    {req.amount !== null && (
                      <div className="shrink-0 text-right">
                        <div className="text-base font-bold tabular-nums text-[var(--foreground)]">
                          {formatCurrency(req.amount)}
                        </div>
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          {req.requesterUserId === user.id &&
                            req.status === "pending"
                            ? "Self-approval blocked"
                            : "Snapshot amount"}
                        </div>
                      </div>
                    )}
                  </div>
                </CardHeader>

                <CardContent className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)]">
                  <div className="text-xs text-[var(--muted-foreground)]">
                    {req.decisionReason ? (
                      <span>
                        Note:{" "}
                        <span className="text-[var(--foreground)]">
                          {req.decisionReason}
                        </span>
                      </span>
                    ) : (
                      <span>
                        Eligible roles:{" "}
                        {(req.policySnapshot.eligibleRoles ?? ["owner", "admin"]).join(
                          ", ",
                        )}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {eligibleToReview && (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          disabled={actionBusyId === req.id}
                          onClick={() => {
                            setApproveComment("");
                            setApproveTarget(req);
                          }}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Approve
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={actionBusyId === req.id}
                          onClick={() => {
                            setRejectReason("");
                            setRejectError(null);
                            setRejectTarget(req);
                          }}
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
                        onClick={() => {
                          setEditDraftTarget(req);
                          setEditDraftSummary(req.summary);
                          setEditDraftAmount(
                            req.amount !== null ? String(req.amount) : "",
                          );
                          setEditDraftNotes(
                            typeof req.payload.notes === "string"
                              ? req.payload.notes
                              : "",
                          );
                          setEditDraftError(null);
                        }}
                      >
                        <FileEdit className="h-3.5 w-3.5" />
                        Edit & Submit Draft
                      </Button>
                    )}

                    {canCancel && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={actionBusyId === req.id}
                        onClick={() => void submitDecision(req, "cancelled")}
                      >
                        Cancel Request
                      </Button>
                    )}

                    {executedHref && (
                      <Link
                        href={executedHref}
                        className={buttonVariants({
                          variant: "outline",
                          size: "sm",
                        })}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        View Executed Record
                      </Link>
                    )}

                    <Link
                      href={`/approvals/${req.id}`}
                      className={buttonVariants({
                        variant: "ghost",
                        size: "sm",
                      })}
                    >
                      Inspect
                    </Link>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Approve Confirmation Dialog */}
      <Dialog
        open={Boolean(approveTarget)}
        onOpenChange={(o) => !o && setApproveTarget(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              Approve {approveTarget?.requestNumber}
            </DialogTitle>
            <DialogDescription>
              {approveTarget &&
                approveTarget.approvalsCount + 1 >= approveTarget.requiredApprovals
                ? "Final approval will atomically execute this operation in the workspace ledger."
                : "Your approval step will be recorded toward the required multi-approver threshold."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3 text-xs space-y-1">
              <div className="font-semibold text-[var(--foreground)]">
                {approveTarget?.summary}
              </div>
              {approveTarget?.amount !== null &&
                approveTarget?.amount !== undefined && (
                  <div className="font-bold tabular-nums">
                    {formatCurrency(approveTarget.amount)}
                  </div>
                )}
            </div>
            <div>
              <label
                htmlFor="approve-comment-input"
                className="mb-1 block text-xs font-medium"
              >
                Approval Comment (Optional)
              </label>
              <Input
                id="approve-comment-input"
                value={approveComment}
                onChange={(e) => setApproveComment(e.target.value)}
                placeholder="Verified invoice / budget limits..."
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setApproveTarget(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={Boolean(actionBusyId)}
                onClick={() =>
                  approveTarget &&
                  void submitDecision(approveTarget, "approved", approveComment)
                }
              >
                {actionBusyId && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                Confirm Approval
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Reject Reason Dialog */}
      <Dialog
        open={Boolean(rejectTarget)}
        onOpenChange={(o) => !o && setRejectTarget(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Reject {rejectTarget?.requestNumber}</DialogTitle>
            <DialogDescription>
              A clear rejection reason (minimum 3 characters) is mandatory and logged in Audit History.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Explain why this request is rejected..."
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
                onClick={() => setRejectTarget(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={
                  Boolean(actionBusyId) || rejectReason.trim().length < 3
                }
                onClick={() =>
                  rejectTarget &&
                  void submitDecision(rejectTarget, "rejected", rejectReason)
                }
                className="bg-[var(--money-out-accent)] text-white hover:opacity-90"
              >
                {actionBusyId && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                Confirm Rejection
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* New Money Out Draft Dialog */}
      <Dialog open={draftModalOpen} onOpenChange={setDraftModalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>New Money Out Draft Request</DialogTitle>
            <DialogDescription>
              Save an editable draft approval request before submitting it into the maker-checker queue.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateDraft} className="space-y-3">
            <div>
              <label
                htmlFor="draft-ws"
                className="mb-1 block text-xs font-medium"
              >
                Workspace
              </label>
              <select
                id="draft-ws"
                value={draftWorkspaceId}
                onChange={(e) => setDraftWorkspaceId(e.target.value)}
                className={cn(SELECT_CONTROL_CLASS, "w-full")}
              >
                {realWorkspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="draft-amount"
                className="mb-1 block text-xs font-medium"
              >
                Amount (₹)
              </label>
              <Input
                id="draft-amount"
                type="number"
                min="1"
                step="0.01"
                required
                value={draftAmount}
                onChange={(e) => setDraftAmount(e.target.value)}
                placeholder="15000"
              />
            </div>
            <div>
              <label
                htmlFor="draft-purpose"
                className="mb-1 block text-xs font-medium"
              >
                Purpose
              </label>
              <Input
                id="draft-purpose"
                required
                value={draftPurpose}
                onChange={(e) => setDraftPurpose(e.target.value)}
                placeholder="Vendor invoice settlement"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label
                  htmlFor="draft-cat"
                  className="mb-1 block text-xs font-medium"
                >
                  Category
                </label>
                <select
                  id="draft-cat"
                  value={draftCategory}
                  onChange={(e) => setDraftCategory(e.target.value)}
                  className={cn(SELECT_CONTROL_CLASS, "w-full")}
                >
                  {MONEY_OUT_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="draft-method"
                  className="mb-1 block text-xs font-medium"
                >
                  Method
                </label>
                <select
                  id="draft-method"
                  value={draftMethod}
                  onChange={(e) =>
                    setDraftMethod(e.target.value as PaymentMethod)
                  }
                  className={cn(SELECT_CONTROL_CLASS, "w-full")}
                >
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {m.replace("_", " ").toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label
                htmlFor="draft-notes"
                className="mb-1 block text-xs font-medium"
              >
                Notes
              </label>
              <Input
                id="draft-notes"
                value={draftNotes}
                onChange={(e) => setDraftNotes(e.target.value)}
                placeholder="Optional internal notes..."
              />
            </div>
            {newDraftError && (
              <div className="text-xs text-[var(--money-out-text)]">
                {newDraftError}
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setDraftModalOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={savingNewDraft}>
                {savingNewDraft && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                Save Draft
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Edit & Submit Draft Dialog */}
      <Dialog
        open={Boolean(editDraftTarget)}
        onOpenChange={(o) => !o && setEditDraftTarget(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              Edit Draft {editDraftTarget?.requestNumber}
            </DialogTitle>
            <DialogDescription>
              Draft requests can be revised safely until submitted. Submitted requests lock their payload.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label
                htmlFor="edit-draft-summary"
                className="mb-1 block text-xs font-medium"
              >
                Summary / Purpose
              </label>
              <Input
                id="edit-draft-summary"
                value={editDraftSummary}
                onChange={(e) => setEditDraftSummary(e.target.value)}
              />
            </div>
            <div>
              <label
                htmlFor="edit-draft-amount"
                className="mb-1 block text-xs font-medium"
              >
                Amount (₹)
              </label>
              <Input
                id="edit-draft-amount"
                type="number"
                min="1"
                step="0.01"
                value={editDraftAmount}
                onChange={(e) => setEditDraftAmount(e.target.value)}
              />
            </div>
            <div>
              <label
                htmlFor="edit-draft-notes"
                className="mb-1 block text-xs font-medium"
              >
                Notes
              </label>
              <Input
                id="edit-draft-notes"
                value={editDraftNotes}
                onChange={(e) => setEditDraftNotes(e.target.value)}
              />
            </div>
            {editDraftError && (
              <div className="text-xs text-[var(--money-out-text)]">
                {editDraftError}
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                disabled={savingEditDraft}
                onClick={() => void handleSaveEditDraft(false)}
              >
                Save Draft
              </Button>
              <Button
                type="button"
                disabled={savingEditDraft}
                onClick={() => void handleSaveEditDraft(true)}
              >
                {savingEditDraft && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                Submit for Approval
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function ApprovalsCacheSync({
  data,
  schemaPending = false,
  errorMessage,
}: {
  data: ApprovalsCenterData;
  schemaPending?: boolean;
  errorMessage?: string;
}) {
  if (errorMessage) return null;
  return (
    <ModuleCacheSync
      moduleKey="approvals"
      data={data}
      schemaPending={schemaPending}
    />
  );
}

export function ApprovalsCachedFallback() {
  const cached = useCachedModuleSnapshot<ApprovalsCenterData>("approvals");
  if (!cached || !cached.data?.requests) {
    return (
      <InlineRoutePendingState
        title="Approval Center"
        description="Loading pending approval requests and policy snapshots..."
      />
    );
  }
  return (
    <>
      <BackgroundSyncBanner />
      <ApprovalsManager
        initialData={cached.data}
        schemaPending={cached.schemaPending}
      />
    </>
  );
}