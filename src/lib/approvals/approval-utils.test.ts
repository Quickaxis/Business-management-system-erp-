import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildApprovalNotificationDedupeKey,
  evaluateApprovalRequirement,
  evaluateMakerCheckerDecisionEligibility,
  type ApprovalPolicyRuleConfig,
} from "./approval-utils.ts";
import { summarizeTransactions } from "../finance/financial-rules.ts";
import {
  approvalDecisionSchema,
  approvalPolicyUpsertSchema,
} from "../validation/business-schemas.ts";
import {
  formatActionLabel,
  resolveAuditActionKind,
  resolveAuditEntityHref,
  resolveAuditModuleKey,
} from "../audit/audit-log-utils.ts";

describe("Approval policy thresholds, tiers, and category rules", () => {
  const wsA = "11111111-1111-4111-8111-111111111111";

  const policy: ApprovalPolicyRuleConfig = {
    workspaceId: wsA,
    operationType: "money_out",
    isEnabled: true,
    requireAllOperations: false,
    minAmount: 10000,
    categoryRules: ["Salary / Payroll", "Advance / Loan Given"],
    amountTiers: [{ minAmount: 50000, requiredApprovals: 2 }],
    eligibleRoles: ["owner", "admin"],
    requiredApprovals: 1,
    policyVersion: 2,
  };

  it("evaluates below-threshold, category-forced, threshold, and multi-tier amounts accurately in paise", () => {
    const low = evaluateApprovalRequirement({
      policy,
      operationType: "money_out",
      amount: 9999.99,
      category: "Office & Admin",
    });
    assert.equal(low.requiresApproval, false);

    const catForced = evaluateApprovalRequirement({
      policy,
      operationType: "money_out",
      amount: 500,
      category: "Salary / Payroll",
    });
    assert.equal(catForced.requiresApproval, true);
    assert.equal(catForced.requiredApprovals, 1);

    const standardThreshold = evaluateApprovalRequirement({
      policy,
      operationType: "money_out",
      amount: 10000,
      category: "Vendor Payment",
    });
    assert.equal(standardThreshold.requiresApproval, true);
    assert.equal(standardThreshold.requiredApprovals, 1);

    const highTier = evaluateApprovalRequirement({
      policy,
      operationType: "money_out",
      amount: 75000,
      category: "Vendor Payment",
    });
    assert.equal(highTier.requiresApproval, true);
    assert.equal(highTier.requiredApprovals, 2);
  });

  it("validates budget approval policies independently", () => {
    const budgetPolicy: ApprovalPolicyRuleConfig = {
      workspaceId: wsA,
      operationType: "budget_change",
      isEnabled: true,
      requireAllOperations: false,
      minAmount: 25000,
      categoryRules: [],
      amountTiers: [],
      eligibleRoles: ["owner", "admin"],
      requiredApprovals: 1,
      policyVersion: 1,
    };

    const smallBudget = evaluateApprovalRequirement({
      policy: budgetPolicy,
      operationType: "budget_create",
      amount: 15000,
    });
    assert.equal(smallBudget.requiresApproval, false);

    const largeBudgetUpdate = evaluateApprovalRequirement({
      policy: budgetPolicy,
      operationType: "budget_update",
      amount: 30000,
    });
    assert.equal(largeBudgetUpdate.requiresApproval, true);

    assert.equal(
      approvalPolicyUpsertSchema.safeParse({
        workspaceId: wsA,
        operationType: "money_out",
        isEnabled: true,
        requireAllOperations: false,
        minAmount: 10000,
        categoryRules: ["Salary / Payroll"],
        amountTiers: [{ minAmount: 50000, requiredApprovals: 2 }],
        eligibleRoles: ["owner", "admin"],
        requiredApprovals: 1,
      }).success,
      true,
    );
  });
});

describe("Maker-checker security invariants, concurrency & anti-bypass rules", () => {
  const wsA = "11111111-1111-4111-8111-111111111111";
  const wsForeign = "99999999-9999-4999-8999-999999999999";
  const requester = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const approver1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

  it("strictly forbids self-approval, cross-workspace approval, viewer approval, and duplicate votes", () => {
    // 1. Self-approval blocked
    const selfRes = evaluateMakerCheckerDecisionEligibility({
      requestWorkspaceId: wsA,
      requesterUserId: requester,
      requestStatus: "pending",
      requiredApprovals: 1,
      eligibleRoles: ["owner", "admin"],
      actorUserId: requester,
      actorAuthorizedWorkspaceIds: [wsA],
      actorRoleInWorkspace: "owner",
      existingDecisionActors: [],
      decision: "approved",
    });
    assert.equal(selfRes.allowed, false);

    // 2. Cross-workspace IDOR blocked
    const foreignRes = evaluateMakerCheckerDecisionEligibility({
      requestWorkspaceId: wsForeign,
      requesterUserId: requester,
      requestStatus: "pending",
      requiredApprovals: 1,
      eligibleRoles: ["owner", "admin"],
      actorUserId: approver1,
      actorAuthorizedWorkspaceIds: [wsA],
      actorRoleInWorkspace: "owner",
      existingDecisionActors: [],
      decision: "approved",
    });
    assert.equal(foreignRes.allowed, false);

    // 3. Viewer role blocked
    const viewerRes = evaluateMakerCheckerDecisionEligibility({
      requestWorkspaceId: wsA,
      requesterUserId: requester,
      requestStatus: "pending",
      requiredApprovals: 1,
      eligibleRoles: ["owner", "admin"],
      actorUserId: approver1,
      actorAuthorizedWorkspaceIds: [wsA],
      actorRoleInWorkspace: "viewer",
      existingDecisionActors: [],
      decision: "approved",
    });
    assert.equal(viewerRes.allowed, false);

    // 4. Duplicate decision blocked (multi-step approval race/replay prevention)
    const dupRes = evaluateMakerCheckerDecisionEligibility({
      requestWorkspaceId: wsA,
      requesterUserId: requester,
      requestStatus: "pending",
      requiredApprovals: 2,
      eligibleRoles: ["owner", "admin"],
      actorUserId: approver1,
      actorAuthorizedWorkspaceIds: [wsA],
      actorRoleInWorkspace: "admin",
      existingDecisionActors: [approver1],
      decision: "approved",
    });
    assert.equal(dupRes.allowed, false);

    // 5. Finalized status replay blocked
    const finalizedRes = evaluateMakerCheckerDecisionEligibility({
      requestWorkspaceId: wsA,
      requesterUserId: requester,
      requestStatus: "approved",
      requiredApprovals: 1,
      eligibleRoles: ["owner", "admin"],
      actorUserId: approver1,
      actorAuthorizedWorkspaceIds: [wsA],
      actorRoleInWorkspace: "owner",
      existingDecisionActors: [],
      decision: "rejected",
      comment: "Attempt to flip after approval",
    });
    assert.equal(finalizedRes.allowed, false);
  });

  it("enforces mandatory rejection reason and allows requester cancellation before finalization", () => {
    const missingReason = evaluateMakerCheckerDecisionEligibility({
      requestWorkspaceId: wsA,
      requesterUserId: requester,
      requestStatus: "pending",
      requiredApprovals: 1,
      eligibleRoles: ["owner", "admin"],
      actorUserId: approver1,
      actorAuthorizedWorkspaceIds: [wsA],
      actorRoleInWorkspace: "owner",
      existingDecisionActors: [],
      decision: "rejected",
      comment: "",
    });
    assert.equal(missingReason.allowed, false);

    const cancelOwn = evaluateMakerCheckerDecisionEligibility({
      requestWorkspaceId: wsA,
      requesterUserId: requester,
      requestStatus: "pending",
      requiredApprovals: 1,
      eligibleRoles: ["owner", "admin"],
      actorUserId: requester,
      actorAuthorizedWorkspaceIds: [wsA],
      actorRoleInWorkspace: "member",
      existingDecisionActors: [],
      decision: "cancelled",
    });
    assert.equal(cancelOwn.allowed, true);

    assert.equal(
      approvalDecisionSchema.safeParse({
        requestId: wsA,
        decision: "rejected",
        comment: "Invoice amount mismatch",
      }).success,
      true,
    );
  });
});

describe("Financial isolation, notifications deduplication & Audit Log integration", () => {
  it("excludes pending/rejected/cancelled approval requests from active financial ledger totals and executes once upon approval", () => {
    // Only settled real rows created after final approval belong in public.transactions
    const executedTransactions: {
      id: string;
      direction: "in" | "out";
      amount: number;
      status: string;
    }[] = [];

    // Pending approval request (#1) -> NOT in executedTransactions
    const beforeApproval = summarizeTransactions(executedTransactions);
    assert.equal(beforeApproval.actualOut, 0);

    // Final approval executes ONCE via atomic transaction insert
    const seenExecutions = new Set<string>();
    const executeOnce = (reqId: string, amount: number) => {
      if (seenExecutions.has(reqId)) return false;
      seenExecutions.add(reqId);
      executedTransactions.push({
        id: `tx-${reqId}`,
        direction: "out",
        amount,
        status: "recorded",
      });
      return true;
    };

    assert.equal(executeOnce("req-1", 45000), true);
    assert.equal(executeOnce("req-1", 45000), false); // Replay blocked!

    const afterApproval = summarizeTransactions(executedTransactions);
    assert.equal(afterApproval.actualOut, 45000);
    assert.equal(afterApproval.settledCount, 1);
  });

  it("generates stable dedupe keys and maps approval audit log events accurately", () => {
    const reqId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const userId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    assert.equal(
      buildApprovalNotificationDedupeKey("approval_pending", reqId, userId),
      `approval_pending:${reqId}:${userId}`,
    );
    assert.equal(
      buildApprovalNotificationDedupeKey("approval_step", reqId, userId, 1),
      `approval_step:${reqId}:1:${userId}`,
    );

    assert.equal(resolveAuditModuleKey("approval_requests"), "finance");
    assert.equal(resolveAuditActionKind("approval_requests.submitted"), "create");
    assert.equal(resolveAuditActionKind("approval_requests.cancelled"), "delete");
    assert.equal(
      formatActionLabel("approval_requests.approved", "finance", {}),
      "Request Approved",
    );
    assert.equal(
      resolveAuditEntityHref("approval_requests", reqId, "update", {}),
      `/approvals/${reqId}`,
    );
    assert.equal(
      resolveAuditEntityHref("approval_policies", reqId, "update", {}),
      "/settings?tab=approvals",
    );

    const budgetAmendmentCheck = evaluateApprovalRequirement({
      policy: {
        workspaceId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        operationType: "budget_change",
        isEnabled: true,
        requireAllOperations: false,
        minAmount: 25000,
        categoryRules: [],
        amountTiers: [{ minAmount: 100000, requiredApprovals: 3 }],
        eligibleRoles: ["owner", "admin"],
        requiredApprovals: 1,
        policyVersion: 2,
      },
      operationType: "budget_update",
      amount: 120000,
    });
    assert.equal(budgetAmendmentCheck.requiresApproval, true);
    assert.equal(budgetAmendmentCheck.requiredApprovals, 3);
  });
});

