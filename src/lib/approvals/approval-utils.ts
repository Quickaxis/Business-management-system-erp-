import { toPaise } from "../finance/financial-rules.ts";

export type ApprovalOperationType = "money_out" | "budget_create" | "budget_update";
export type ApprovalPolicyOperationType = "money_out" | "budget_change";
export type ApprovalRequestStatus =
  | "draft"
  | "pending"
  | "approved"
  | "rejected"
  | "cancelled"
  | "expired";
export type ApprovalDecisionAction =
  | "draft_saved"
  | "submitted"
  | "approved"
  | "rejected"
  | "cancelled";

export type WorkspaceMemberRole = "owner" | "admin" | "member" | "viewer";
export type EligibleApproverRole = "owner" | "admin" | "member";

export interface ApprovalAmountTier {
  minAmount: number;
  requiredApprovals: number;
}

export interface ApprovalPolicyRuleConfig {
  id?: string;
  workspaceId: string;
  operationType: ApprovalPolicyOperationType;
  isEnabled: boolean;
  requireAllOperations: boolean;
  minAmount: number;
  categoryRules: string[];
  amountTiers: ApprovalAmountTier[];
  eligibleRoles: EligibleApproverRole[];
  requiredApprovals: number;
  policyVersion: number;
}

export const APPROVAL_OPERATION_LABELS: Record<ApprovalOperationType, string> = {
  money_out: "Money Out Payment",
  budget_create: "New Budget Creation",
  budget_update: "Budget Amendment",
};

export const APPROVAL_STATUS_LABELS: Record<ApprovalRequestStatus, string> = {
  draft: "Draft",
  pending: "Pending Approval",
  approved: "Approved",
  rejected: "Rejected",
  cancelled: "Cancelled",
  expired: "Expired",
};

/**
 * Evaluates deterministically in integer paise whether an operation requires maker-checker approval
 * and computes how many approvals are needed from policy rules + amount tiers.
 */
export function evaluateApprovalRequirement({
  policy,
  operationType,
  amount,
  category,
}: {
  policy: ApprovalPolicyRuleConfig | null | undefined;
  operationType: ApprovalOperationType;
  amount: number | null;
  category?: string | null;
}): {
  requiresApproval: boolean;
  requiredApprovals: number;
  reason: string | null;
} {
  if (!policy || !policy.isEnabled) {
    return { requiresApproval: false, requiredApprovals: 1, reason: null };
  }

  const expectedPolicyOp: ApprovalPolicyOperationType =
    operationType === "money_out" ? "money_out" : "budget_change";
  if (policy.operationType !== expectedPolicyOp) {
    return { requiresApproval: false, requiredApprovals: 1, reason: null };
  }

  const cleanCat = category?.trim() || "General";
  const amountPaise = amount !== null ? toPaise(amount) : null;
  const minPaise = toPaise(policy.minAmount);

  let triggered = false;
  let reason: string | null = null;

  if (policy.requireAllOperations) {
    triggered = true;
    reason = "Workspace policy requires approval for all operations of this type.";
  } else if (amountPaise !== null && amountPaise >= minPaise) {
    triggered = true;
    reason = `Amount meets/exceeds approval threshold (₹${policy.minAmount.toLocaleString("en-IN")}).`;
  } else if (
    operationType === "money_out" &&
    policy.categoryRules.includes(cleanCat)
  ) {
    triggered = true;
    reason = `Category "${cleanCat}" requires maker-checker approval.`;
  }

  if (!triggered) {
    return { requiresApproval: false, requiredApprovals: 1, reason: null };
  }

  let requiredApprovals = Math.min(5, Math.max(1, policy.requiredApprovals));
  if (amountPaise !== null && Array.isArray(policy.amountTiers)) {
    for (const tier of policy.amountTiers) {
      if (amountPaise >= toPaise(tier.minAmount)) {
        requiredApprovals = Math.max(
          requiredApprovals,
          Math.min(5, Math.max(1, Math.trunc(tier.requiredApprovals))),
        );
      }
    }
  }

  return { requiresApproval: true, requiredApprovals, reason };
}

/**
 * Authoritative maker-checker permission check mirroring SQL process_approval_decision rules.
 */
export function evaluateMakerCheckerDecisionEligibility({
  requestWorkspaceId,
  requesterUserId,
  requestStatus,
  requiredApprovals,
  eligibleRoles,
  actorUserId,
  actorAuthorizedWorkspaceIds,
  actorRoleInWorkspace,
  existingDecisionActors,
  decision,
  comment,
}: {
  requestWorkspaceId: string;
  requesterUserId: string;
  requestStatus: ApprovalRequestStatus;
  requiredApprovals: number;
  eligibleRoles: readonly string[];
  actorUserId: string;
  actorAuthorizedWorkspaceIds: readonly string[];
  actorRoleInWorkspace: WorkspaceMemberRole | null;
  existingDecisionActors: readonly string[];
  decision: "approved" | "rejected" | "cancelled";
  comment?: string | null;
}): { allowed: boolean; reason?: string } {
  if (!actorAuthorizedWorkspaceIds.includes(requestWorkspaceId) || !actorRoleInWorkspace) {
    return { allowed: false, reason: "Cross-workspace access denied." };
  }

  if (
    requestStatus === "approved" ||
    requestStatus === "rejected" ||
    requestStatus === "cancelled" ||
    requestStatus === "expired"
  ) {
    return {
      allowed: false,
      reason: `Cannot change finalized decision (${requestStatus}).`,
    };
  }

  if (decision === "cancelled") {
    const canCancel =
      requesterUserId === actorUserId ||
      actorRoleInWorkspace === "owner" ||
      actorRoleInWorkspace === "admin";
    return canCancel
      ? { allowed: true }
      : { allowed: false, reason: "Only the requester or admin/owner may cancel." };
  }

  if (requestStatus !== "pending") {
    return { allowed: false, reason: "Draft requests must be submitted before review." };
  }

  if (requesterUserId === actorUserId) {
    return {
      allowed: false,
      reason: "Maker-checker violation: requester cannot approve or reject their own request.",
    };
  }

  if (
    actorRoleInWorkspace === "viewer" ||
    !eligibleRoles.includes(actorRoleInWorkspace)
  ) {
    return {
      allowed: false,
      reason: `Role "${actorRoleInWorkspace}" is not eligible to decide this request.`,
    };
  }

  if (existingDecisionActors.includes(actorUserId)) {
    return {
      allowed: false,
      reason: "Duplicate decision blocked: you have already recorded a decision on this request.",
    };
  }

  if (decision === "rejected" && (!comment || comment.trim().length < 3)) {
    return {
      allowed: false,
      reason: "A rejection reason (at least 3 characters) is required.",
    };
  }

  void requiredApprovals;
  return { allowed: true };
}

export function buildApprovalNotificationDedupeKey(
  eventType:
    | "approval_pending"
    | "approval_step"
    | "approval_approved"
    | "approval_rejected"
    | "approval_cancelled",
  requestId: string,
  recipientUserId: string,
  stepCount?: number,
): string {
  if (eventType === "approval_step") {
    return `approval_step:${requestId}:${stepCount ?? 1}:${recipientUserId}`;
  }
  return `${eventType}:${requestId}:${recipientUserId}`;
}

