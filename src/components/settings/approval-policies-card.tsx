"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  Plus,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useWorkspace } from "@/context/workspace-context";
import { upsertApprovalPolicyAction } from "@/lib/actions/business-actions";
import type {
  ApprovalAmountTier,
  ApprovalPolicyOperationType,
  EligibleApproverRole,
  WorkspaceMemberRole,
} from "@/lib/approvals/approval-utils";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import { MONEY_OUT_CATEGORY_GROUPS } from "@/lib/validation/business-constants";
import type { ApprovalPolicyRecord } from "@/types/workspace";

const ROLE_OPTIONS: { id: EligibleApproverRole; label: string }[] = [
  { id: "owner", label: "Owner" },
  { id: "admin", label: "Admin" },
  { id: "member", label: "Member" },
];

const QUICK_MONEY_OUT_CATEGORIES = Array.from(
  new Set(MONEY_OUT_CATEGORY_GROUPS.flatMap((g) => g.items)),
);

interface PolicyFormState {
  isEnabled: boolean;
  requireAllOperations: boolean;
  minAmount: string;
  categoryRules: string[];
  amountTiers: { minAmount: string; requiredApprovals: number }[];
  eligibleRoles: EligibleApproverRole[];
  requiredApprovals: number;
  policyVersion: number;
}

function toFormState(existing?: ApprovalPolicyRecord): PolicyFormState {
  if (!existing) {
    return {
      isEnabled: false,
      requireAllOperations: false,
      minAmount: "10000",
      categoryRules: [],
      amountTiers: [],
      eligibleRoles: ["owner", "admin"],
      requiredApprovals: 1,
      policyVersion: 0,
    };
  }
  return {
    isEnabled: existing.isEnabled,
    requireAllOperations: existing.requireAllOperations,
    minAmount: String(existing.minAmount),
    categoryRules: [...existing.categoryRules],
    amountTiers: existing.amountTiers.map((t) => ({
      minAmount: String(t.minAmount),
      requiredApprovals: t.requiredApprovals,
    })),
    eligibleRoles:
      existing.eligibleRoles.length > 0
        ? [...existing.eligibleRoles]
        : ["owner", "admin"],
    requiredApprovals: existing.requiredApprovals,
    policyVersion: existing.policyVersion,
  };
}

export function ApprovalPoliciesCard({
  initialPolicies = [],
  rolesByWorkspace = {},
  activeMemberCountsByWorkspace = {},
  schemaPending = false,
  onDirtyChange,
}: {
  initialPolicies?: ApprovalPolicyRecord[];
  rolesByWorkspace?: Record<string, WorkspaceMemberRole>;
  activeMemberCountsByWorkspace?: Record<string, number>;
  schemaPending?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { user, workspaces, activeWorkspace } = useWorkspace();
  const realWorkspaces = React.useMemo(
    () => workspaces.filter((w) => w.kind !== "consolidated"),
    [workspaces],
  );

  const [manualWsId, setManualWsId] = React.useState<string>("");
  const selectedWsId = React.useMemo(() => {
    if (
      activeWorkspace.kind !== "consolidated" &&
      realWorkspaces.some((w) => w.id === activeWorkspace.id)
    ) {
      return activeWorkspace.id;
    }
    if (manualWsId && realWorkspaces.some((w) => w.id === manualWsId)) {
      return manualWsId;
    }
    return realWorkspaces[0]?.id ?? "";
  }, [activeWorkspace, realWorkspaces, manualWsId]);

  const [policies, setPolicies] =
    React.useState<ApprovalPolicyRecord[]>(initialPolicies);
  const [prevInitialPolicies, setPrevInitialPolicies] =
    React.useState(initialPolicies);
  if (prevInitialPolicies !== initialPolicies) {
    setPrevInitialPolicies(initialPolicies);
    setPolicies(initialPolicies);
  }

  const selectedWs = realWorkspaces.find((w) => w.id === selectedWsId);
  const myRole: WorkspaceMemberRole =
    rolesByWorkspace[selectedWsId] ??
    (selectedWs?.ownerUserId === user.id ? "owner" : "member");
  const canEdit = myRole === "owner" || myRole === "admin";
  const activeMembersCount = activeMemberCountsByWorkspace[selectedWsId] ?? 1;

  const existingMoneyOut = policies.find(
    (p) => p.workspaceId === selectedWsId && p.operationType === "money_out",
  );
  const existingBudgetChange = policies.find(
    (p) =>
      p.workspaceId === selectedWsId && p.operationType === "budget_change",
  );

  const [moneyOutState, setMoneyOutState] = React.useState<PolicyFormState>(
    () => toFormState(existingMoneyOut),
  );
  const [budgetState, setBudgetState] = React.useState<PolicyFormState>(() =>
    toFormState(existingBudgetChange),
  );
  const [customCategoryInput, setCustomCategoryInput] = React.useState("");

  const moneyOutDirty = React.useMemo(
    () =>
      JSON.stringify(moneyOutState) !==
      JSON.stringify(toFormState(existingMoneyOut)),
    [moneyOutState, existingMoneyOut],
  );
  const budgetDirty = React.useMemo(
    () =>
      JSON.stringify(budgetState) !==
      JSON.stringify(toFormState(existingBudgetChange)),
    [budgetState, existingBudgetChange],
  );

  React.useEffect(() => {
    onDirtyChange?.(moneyOutDirty || budgetDirty);
  }, [moneyOutDirty, budgetDirty, onDirtyChange]);
  const [savingOp, setSavingOp] =
    React.useState<ApprovalPolicyOperationType | null>(null);
  const [feedback, setFeedback] = React.useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const policySyncKey = `${selectedWsId}|${existingMoneyOut?.policyVersion ?? 0}|${existingBudgetChange?.policyVersion ?? 0}`;
  const [lastPolicySyncKey, setLastPolicySyncKey] =
    React.useState(policySyncKey);
  if (lastPolicySyncKey !== policySyncKey) {
    setLastPolicySyncKey(policySyncKey);
    setMoneyOutState(toFormState(existingMoneyOut));
    setBudgetState(toFormState(existingBudgetChange));
  }

  async function savePolicy(
    operationType: ApprovalPolicyOperationType,
    state: PolicyFormState,
  ) {
    if (!selectedWsId || !canEdit || savingOp) return;
    setSavingOp(operationType);
    setFeedback(null);

    const parsedTiers: ApprovalAmountTier[] = state.amountTiers
      .map((t) => ({
        minAmount: Number(t.minAmount),
        requiredApprovals: Math.min(5, Math.max(1, Number(t.requiredApprovals))),
      }))
      .filter((t) => Number.isFinite(t.minAmount) && t.minAmount >= 0);

    const res = await upsertApprovalPolicyAction({
      workspaceId: selectedWsId,
      operationType,
      isEnabled: state.isEnabled,
      requireAllOperations: state.requireAllOperations,
      minAmount: Number(state.minAmount || 0),
      categoryRules:
        operationType === "money_out" ? state.categoryRules : [],
      amountTiers: parsedTiers,
      eligibleRoles:
        state.eligibleRoles.length > 0
          ? state.eligibleRoles
          : ["owner", "admin"],
      requiredApprovals: state.requiredApprovals,
    });

    setSavingOp(null);
    if (res.status === "error" || !res.data) {
      setFeedback({
        type: "error",
        text: res.message ?? "Unable to save approval policy.",
      });
      return;
    }

    const updatedRecord: ApprovalPolicyRecord = {
      id: res.data.id,
      workspaceId: selectedWsId,
      workspaceName: selectedWs?.name ?? "Workspace",
      operationType,
      isEnabled: state.isEnabled,
      requireAllOperations: state.requireAllOperations,
      minAmount: Number(state.minAmount || 0),
      categoryRules:
        operationType === "money_out" ? state.categoryRules : [],
      amountTiers: parsedTiers,
      eligibleRoles:
        state.eligibleRoles.length > 0
          ? state.eligibleRoles
          : ["owner", "admin"],
      requiredApprovals: state.requiredApprovals,
      policyVersion: res.data.policyVersion,
    };

    setPolicies((prev) => {
      const rest = prev.filter(
        (p) =>
          !(
            p.workspaceId === selectedWsId &&
            p.operationType === operationType
          ),
      );
      return [...rest, updatedRecord];
    });
    invalidateModulesForDomain("approval");
    invalidateModulesForDomain("category");
    setFeedback({
      type: "success",
      text: res.message ?? "Approval policy saved.",
    });
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-col gap-3 border-b border-[var(--border)] sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[var(--primary)]" />
              <span>Maker-Checker Approval Policies</span>
            </CardTitle>
            <CardDescription>
              Enforce workspace approval gates before high-value Money Out payments or Budget amendments execute in the ledger.
            </CardDescription>
          </div>
          <Link
            href="/approvals"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Open Approval Queue
          </Link>
        </CardHeader>

        <CardContent className="pt-4 space-y-4">
          {schemaPending && (
            <div className="rounded-xl border border-[var(--pending-border)] bg-[var(--pending-bg)] p-3 text-xs text-[var(--pending-text)]">
              Approval policy tables await Supabase migration{" "}
              <code>20261128000015_approval_workflows.sql</code>.
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3">
            <div className="flex items-center gap-2.5">
              <label
                htmlFor="approval-policy-workspace"
                className="text-xs font-semibold text-[var(--foreground)]"
              >
                Target Workspace:
              </label>
              <select
                id="approval-policy-workspace"
                value={selectedWsId}
                onChange={(e) => {
                  setManualWsId(e.target.value);
                  setFeedback(null);
                }}
                className={cn(SELECT_CONTROL_CLASS, "h-8 min-w-[210px]")}
              >
                {realWorkspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.kind})
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant="outline">Your role: {myRole}</Badge>
              <Badge variant={activeMembersCount >= 2 ? "positive" : "warning"}>
                {activeMembersCount} active member
                {activeMembersCount === 1 ? "" : "s"}
              </Badge>
            </div>
          </div>

          {!canEdit && (
            <div className="rounded-xl border border-[var(--pending-border)] bg-[var(--pending-bg)] p-3 text-xs text-[var(--pending-text)]">
              Read-only view: Only workspace owners or admins can modify approval policies.
            </div>
          )}

          {activeMembersCount < 2 && (
            <div className="flex items-start gap-2.5 rounded-xl border border-[var(--pending-border)] bg-[var(--pending-bg)] p-3 text-xs text-[var(--pending-text)]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <div className="font-semibold">
                  Single-member workspace maker-checker notice
                </div>
                <p className="mt-0.5 leading-relaxed">
                  Requesters cannot approve their own submissions under database-enforced maker-checker rules. Ensure another active eligible workspace member exists before enabling mandatory approval rules, or requests will wait in Pending until a second approver is added.
                </p>
              </div>
            </div>
          )}

          {feedback && (
            <div
              className={cn(
                "flex items-center gap-2 rounded-xl border px-3 py-2 text-xs",
                feedback.type === "success"
                  ? "border-[var(--money-in-border)] bg-[var(--money-in-bg)] text-[var(--money-in-text)]"
                  : "border-[var(--money-out-border)] bg-[var(--money-out-bg)] text-[var(--money-out-text)]",
              )}
            >
              {feedback.type === "success" ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : (
                <AlertTriangle className="h-4 w-4 shrink-0" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}
        </CardContent>
      </Card>

      <PolicyEditorSection
        title="Money Out Payment Approvals"
        description="Require secondary approval before outbound payments above threshold or in controlled categories hit ledger transactions."
        operationType="money_out"
        state={moneyOutState}
        isDirty={moneyOutDirty}
        onChange={setMoneyOutState}
        onSave={() => void savePolicy("money_out", moneyOutState)}
        saving={savingOp === "money_out"}
        disabled={!canEdit || schemaPending}
        showCategories
        customCategoryInput={customCategoryInput}
        onCustomCategoryInputChange={setCustomCategoryInput}
      />

      <PolicyEditorSection
        title="Budget Creation & Amendment Approvals"
        description="Protect spending caps and income targets against unreviewed creation or material amount/scope changes."
        operationType="budget_change"
        state={budgetState}
        isDirty={budgetDirty}
        onChange={setBudgetState}
        onSave={() => void savePolicy("budget_change", budgetState)}
        saving={savingOp === "budget_change"}
        disabled={!canEdit || schemaPending}
        showCategories={false}
        customCategoryInput=""
        onCustomCategoryInputChange={() => {}}
      />
    </div>
  );
}

function PolicyEditorSection({
  title,
  description,
  operationType,
  state,
  isDirty,
  onChange,
  onSave,
  saving,
  disabled,
  showCategories,
  customCategoryInput,
  onCustomCategoryInputChange,
}: {
  title: string;
  description: string;
  operationType: ApprovalPolicyOperationType;
  state: PolicyFormState;
  isDirty: boolean;
  onChange: React.Dispatch<React.SetStateAction<PolicyFormState>>;
  onSave: () => void;
  saving: boolean;
  disabled: boolean;
  showCategories: boolean;
  customCategoryInput: string;
  onCustomCategoryInputChange: (val: string) => void;
}) {
  const [showAdvanced, setShowAdvanced] = React.useState(false);

  const summaryText = !state.isEnabled
    ? "Approval gate is currently disabled."
    : state.requireAllOperations
      ? `Enabled · All requests require ${state.requiredApprovals} approver${state.requiredApprovals === 1 ? "" : "s"}`
      : `Enabled · >= ₹${Number(state.minAmount || 0).toLocaleString("en-IN")} requires ${state.requiredApprovals} approver${state.requiredApprovals === 1 ? "" : "s"}${state.amountTiers.length > 0 ? ` · ${state.amountTiers.length} tier(s)` : ""}${state.categoryRules.length > 0 ? ` · ${state.categoryRules.length} category rule(s)` : ""}`;
  function toggleRole(role: EligibleApproverRole) {
    onChange((prev) => {
      const exists = prev.eligibleRoles.includes(role);
      const next = exists
        ? prev.eligibleRoles.filter((r) => r !== role)
        : [...prev.eligibleRoles, role];
      return {
        ...prev,
        eligibleRoles: next.length > 0 ? next : [role],
      };
    });
  }

  function toggleCategory(cat: string) {
    onChange((prev) => ({
      ...prev,
      categoryRules: prev.categoryRules.includes(cat)
        ? prev.categoryRules.filter((c) => c !== cat)
        : [...prev.categoryRules, cat],
    }));
  }

  function addCustomCategory() {
    const clean = customCategoryInput.trim();
    if (!clean) return;
    onChange((prev) => ({
      ...prev,
      categoryRules: prev.categoryRules.includes(clean)
        ? prev.categoryRules
        : [...prev.categoryRules, clean],
    }));
    onCustomCategoryInputChange("");
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 border-b border-[var(--border)]">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <span>{title}</span>
            {state.policyVersion > 0 && (
              <Badge variant="outline" className="text-[10px]">
                v{state.policyVersion}
              </Badge>
            )}
            <Badge variant={state.isEnabled ? "positive" : "outline"}>
              {state.isEnabled ? "Enabled" : "Disabled"}
            </Badge>
            {isDirty && (
              <Badge variant="warning" className="text-[10px]">
                Unsaved changes
              </Badge>
            )}
          </CardTitle>
          <CardDescription>{description}</CardDescription>
          <p className="mt-1 text-[11px] font-medium text-[var(--foreground)]/80">
            {summaryText}
          </p>
        </div>

        <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-1.5 text-xs font-medium">
          <input
            type="checkbox"
            checked={state.isEnabled}
            disabled={disabled}
            onChange={(e) =>
              onChange((prev) => ({ ...prev, isEnabled: e.target.checked }))
            }
            className="h-3.5 w-3.5 accent-[var(--primary)]"
          />
          Enable Gate
        </label>
      </CardHeader>

      <CardContent className="pt-4 space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label
              htmlFor={`min-amount-${operationType}`}
              className="mb-1 block text-xs font-medium text-[var(--foreground)]"
            >
              Minimum Threshold Amount (₹)
            </label>
            <Input
              id={`min-amount-${operationType}`}
              type="number"
              min="0"
              step="100"
              disabled={disabled || state.requireAllOperations}
              value={state.minAmount}
              onChange={(e) =>
                onChange((prev) => ({ ...prev, minAmount: e.target.value }))
              }
            />
            <p className="mt-1 text-[11px] text-[var(--muted-foreground)]">
              Operations ≥ this amount trigger approval.
            </p>
          </div>

          <div>
            <label
              htmlFor={`req-approvals-${operationType}`}
              className="mb-1 block text-xs font-medium text-[var(--foreground)]"
            >
              Default Required Approvers
            </label>
            <select
              id={`req-approvals-${operationType}`}
              disabled={disabled}
              value={state.requiredApprovals}
              onChange={(e) =>
                onChange((prev) => ({
                  ...prev,
                  requiredApprovals: Number(e.target.value),
                }))
              }
              className={cn(SELECT_CONTROL_CLASS, "w-full")}
            >
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n} independent approver{n === 1 ? "" : "s"}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col justify-center">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-[var(--foreground)]">
              <input
                type="checkbox"
                disabled={disabled}
                checked={state.requireAllOperations}
                onChange={(e) =>
                  onChange((prev) => ({
                    ...prev,
                    requireAllOperations: e.target.checked,
                  }))
                }
                className="h-3.5 w-3.5 accent-[var(--primary)]"
              />
              Require approval for ALL amounts
            </label>
            <p className="mt-1 text-[11px] text-[var(--muted-foreground)]">
              Overrides amount threshold when enabled.
            </p>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-medium text-[var(--foreground)]">
            Eligible Approver Roles (Viewer is always blocked)
          </div>
          <div className="flex flex-wrap gap-2">
            {ROLE_OPTIONS.map((role) => {
              const checked = state.eligibleRoles.includes(role.id);
              return (
                <button
                  key={role.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => toggleRole(role.id)}
                  className={cn(
                    "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                    checked
                      ? "border-[var(--primary)] bg-[var(--primary)]/10 text-[var(--primary)]"
                      : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)]",
                  )}
                >
                  {role.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="border-t border-[var(--border)] pt-3">
          <button
            type="button"
            onClick={() => setShowAdvanced((prev) => !prev)}
            className="flex w-full items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/40 px-3.5 py-2.5 text-left text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--surface-subtle)] cursor-pointer"
          >
            <span>
              Advanced Rules (Escalation Tiers
              {state.amountTiers.length > 0
                ? `: ${state.amountTiers.length}`
                : ""}
              {showCategories && state.categoryRules.length > 0
                ? ` · Category Rules: ${state.categoryRules.length}`
                : ""}
              )
            </span>
            {showAdvanced ? (
              <ChevronDown className="h-4 w-4 text-[var(--muted-foreground)]" />
            ) : (
              <ChevronRight className="h-4 w-4 text-[var(--muted-foreground)]" />
            )}
          </button>

          {showAdvanced && (
            <div className="mt-3 space-y-3">
              <div className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-[var(--foreground)]">
                      Escalation Amount Tiers
                    </div>
                    <div className="text-[11px] text-[var(--muted-foreground)]">
                      Optionally require more approvals for higher value requests.
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={disabled || state.amountTiers.length >= 5}
                    onClick={() =>
                      onChange((prev) => ({
                        ...prev,
                        amountTiers: [
                          ...prev.amountTiers,
                          { minAmount: "50000", requiredApprovals: 2 },
                        ],
                      }))
                    }
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Tier
                  </Button>
                </div>
                {state.amountTiers.map((tier, idx) => (
                  <div key={idx} className="flex flex-wrap items-center gap-2">
                    <Input
                      type="number"
                      min="0"
                      disabled={disabled}
                      value={tier.minAmount}
                      onChange={(e) =>
                        onChange((prev) => ({
                          ...prev,
                          amountTiers: prev.amountTiers.map((item, i) =>
                            i === idx ? { ...item, minAmount: e.target.value } : item,
                          ),
                        }))
                      }
                      placeholder="Min ₹"
                      className="w-36"
                    />
                    <span className="text-xs text-[var(--muted-foreground)]">→</span>
                    <select
                      disabled={disabled}
                      value={tier.requiredApprovals}
                      onChange={(e) =>
                        onChange((prev) => ({
                          ...prev,
                          amountTiers: prev.amountTiers.map((item, i) =>
                            i === idx
                              ? { ...item, requiredApprovals: Number(e.target.value) }
                              : item,
                          ),
                        }))
                      }
                      className={cn(SELECT_CONTROL_CLASS, "w-44")}
                    >
                      {[1, 2, 3, 4, 5].map((n) => (
                        <option key={n} value={n}>
                          {n} approver{n === 1 ? "" : "s"}
                        </option>
                      ))}
                    </select>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      disabled={disabled}
                      onClick={() =>
                        onChange((prev) => ({
                          ...prev,
                          amountTiers: prev.amountTiers.filter((_, i) => i !== idx),
                        }))
                      }
                      aria-label="Remove tier"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))}
              </div>

              {showCategories && (
                <div className="space-y-2 rounded-xl border border-[var(--border)] p-3">
                  <div className="text-xs font-semibold text-[var(--foreground)]">
                    Always Require Approval for Categories (even below ₹ threshold)
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_MONEY_OUT_CATEGORIES.map((cat) => {
                      const active = state.categoryRules.includes(cat);
                      return (
                        <button
                          key={cat}
                          type="button"
                          disabled={disabled}
                          onClick={() => toggleCategory(cat)}
                          className={cn(
                            "rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                            active
                              ? "border-[var(--primary)] bg-[var(--primary)]/10 text-[var(--primary)]"
                              : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)]",
                          )}
                        >
                          {cat}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <Input
                      value={customCategoryInput}
                      disabled={disabled}
                      onChange={(e) => onCustomCategoryInputChange(e.target.value)}
                      placeholder="Add custom category rule..."
                      className="max-w-xs"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={disabled || !customCategoryInput.trim()}
                      onClick={addCustomCategory}
                    >
                      Add Category Rule
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
          <span className="text-[11px] text-[var(--muted-foreground)]">
            {isDirty ? "You have unsaved rule changes." : "All policy changes saved."}
          </span>
          <Button
            type="button"
            disabled={disabled || saving || !isDirty}
            onClick={onSave}
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save Policy Rules
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
