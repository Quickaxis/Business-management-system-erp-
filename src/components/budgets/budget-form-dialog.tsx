"use client";

import * as React from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  createBudgetAction,
  updateBudgetAction,
} from "@/lib/actions/business-actions";
import {
  BUDGET_KIND_LABELS,
  computeBudgetPeriodBounds,
  DEFAULT_BUDGET_THRESHOLDS,
  getTodayIstCalendarYmd,
  type BudgetKind,
  type BudgetPeriodType,
  type BudgetScopeType,
} from "@/lib/budgets/budget-utils";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import {
  MONEY_IN_CATEGORY_GROUPS,
  MONEY_OUT_CATEGORY_GROUPS,
} from "@/lib/validation/business-constants";
import type {
  BudgetRecord,
  Workspace,
  WorkspaceCustomCategory,
} from "@/types/workspace";

const THRESHOLD_PRESETS = [50, 75, 90, 100, 120] as const;

export function BudgetFormDialog({
  open,
  onOpenChange,
  workspaces,
  defaultWorkspaceId,
  projects,
  customCategoriesByWorkspace,
  editingBudget,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaces: Workspace[];
  defaultWorkspaceId: string;
  projects: { id: string; workspaceId: string; name: string }[];
  customCategoriesByWorkspace: Record<string, WorkspaceCustomCategory[]>;
  editingBudget: BudgetRecord | null;
  onSaved?: (budgetId: string) => void;
}) {
  const writableWorkspaces = React.useMemo(
    () => workspaces.filter((w) => w.kind !== "consolidated"),
    [workspaces],
  );

  const [workspaceId, setWorkspaceId] = React.useState(
    editingBudget?.workspaceId ?? defaultWorkspaceId,
  );
  const [budgetKind, setBudgetKind] = React.useState<BudgetKind>(
    editingBudget?.budgetKind ?? "expense_limit",
  );
  const [scopeType, setScopeType] = React.useState<BudgetScopeType>(
    editingBudget?.scopeType ?? "overall",
  );
  const [name, setName] = React.useState(editingBudget?.name ?? "");
  const [amount, setAmount] = React.useState(
    editingBudget ? String(editingBudget.amount) : "",
  );
  const [category, setCategory] = React.useState(
    editingBudget?.category ?? "Materials & Supplies",
  );
  const [projectId, setProjectId] = React.useState(
    editingBudget?.projectId ?? "",
  );
  const [periodType, setPeriodType] = React.useState<BudgetPeriodType>(
    editingBudget?.periodType ?? "monthly",
  );
  const [isRecurring, setIsRecurring] = React.useState(
    editingBudget?.isRecurring ?? true,
  );
  const [startDate, setStartDate] = React.useState(
    editingBudget?.startDate ?? getTodayIstCalendarYmd(),
  );
  const [endDate, setEndDate] = React.useState(
    editingBudget?.endDate ?? getTodayIstCalendarYmd(),
  );
  const [thresholds, setThresholds] = React.useState<number[]>(
    editingBudget?.alertThresholds ?? [...DEFAULT_BUDGET_THRESHOLDS],
  );
  const [notes, setNotes] = React.useState(editingBudget?.notes ?? "");
  const [error, setError] = React.useState<string | null>(null);
  const [pendingApprovalNotice, setPendingApprovalNotice] = React.useState<
    string | null
  >(null);
  const [saving, setSaving] = React.useState(false);

  // Sync cleanly when opening for a new vs edited record
  const syncKey = `${open}|${editingBudget?.id ?? "new"}|${defaultWorkspaceId}`;
  const [lastSyncKey, setLastSyncKey] = React.useState(syncKey);
  if (lastSyncKey !== syncKey) {
    setLastSyncKey(syncKey);
    setPendingApprovalNotice(null);
    setError(null);
    if (open) {
      setWorkspaceId(editingBudget?.workspaceId ?? defaultWorkspaceId);
      setBudgetKind(editingBudget?.budgetKind ?? "expense_limit");
      setScopeType(editingBudget?.scopeType ?? "overall");
      setName(editingBudget?.name ?? "");
      setAmount(editingBudget ? String(editingBudget.amount) : "");
      setCategory(editingBudget?.category ?? "Materials & Supplies");
      setProjectId(editingBudget?.projectId ?? "");
      setPeriodType(editingBudget?.periodType ?? "monthly");
      setIsRecurring(editingBudget?.isRecurring ?? true);
      setStartDate(editingBudget?.startDate ?? getTodayIstCalendarYmd());
      setEndDate(editingBudget?.endDate ?? getTodayIstCalendarYmd());
      setThresholds(
        editingBudget?.alertThresholds ?? [...DEFAULT_BUDGET_THRESHOLDS],
      );
      setNotes(editingBudget?.notes ?? "");
      setError(null);
    }
  }

  const scopedProjects = React.useMemo(
    () => projects.filter((p) => p.workspaceId === workspaceId),
    [projects, workspaceId],
  );

  const availableCategories = React.useMemo(() => {
    const groups =
      budgetKind === "income_target"
        ? MONEY_IN_CATEGORY_GROUPS
        : MONEY_OUT_CATEGORY_GROUPS;
    const base = groups.flatMap((g) => [...g.items]);
    const dir = budgetKind === "income_target" ? "in" : "out";
    const custom = (customCategoriesByWorkspace[workspaceId] ?? [])
      .filter((c) => !c.archived && c.direction === dir)
      .map((c) => c.name);
    return Array.from(new Set([...base, ...custom, "General"]));
  }, [budgetKind, customCategoriesByWorkspace, workspaceId]);

  const previewPeriod = React.useMemo(
    () => computeBudgetPeriodBounds(periodType, startDate, endDate),
    [periodType, startDate, endDate],
  );

  function toggleThreshold(val: number) {
    setThresholds((prev) => {
      if (prev.includes(val)) {
        return prev.length > 1 ? prev.filter((x) => x !== val) : prev;
      }
      return [...prev, val].sort((a, b) => a - b);
    });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);

    const payload = {
      workspaceId,
      name,
      budgetKind,
      scopeType,
      amount: Number(amount),
      category: scopeType === "category" ? category : null,
      projectId: scopeType === "project" ? projectId : null,
      periodType,
      isRecurring: periodType === "custom" ? false : isRecurring,
      startDate,
      endDate: periodType === "custom" ? endDate : null,
      alertThresholds: thresholds,
      notes,
    };

    const res = editingBudget
      ? await updateBudgetAction({ ...payload, budgetId: editingBudget.id })
      : await createBudgetAction(payload);

    setSaving(false);
    if (res.status === "error") {
      setError(res.message ?? "Unable to save budget.");
      return;
    }

    if (res.data?.pendingApproval) {
      invalidateModulesForDomain("approval");
      window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
      setPendingApprovalNotice(
        res.message ??
          `Submitted ${res.data.requestNumber ?? "budget change"} for maker-checker approval.`,
      );
      return;
    }

    invalidateModulesForDomain("budget");
    window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
    onOpenChange(false);
    if (onSaved && res.data?.id) {
      onSaved(res.data.id);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {editingBudget ? "Edit Budget" : "Create Budget or Income Target"}
          </DialogTitle>
          <DialogDescription>
            Configure a workspace-scoped spending cap or income target using IST calendar period boundaries.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {error && (
            <div className="rounded-lg border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
              {error}
            </div>
          )}
          {pendingApprovalNotice && (
            <div className="rounded-lg border border-[var(--pending-border)] bg-[var(--pending-bg)] px-3 py-2.5 text-xs text-[var(--pending-text)] space-y-1">
              <div className="font-semibold">Pending Maker-Checker Approval</div>
              <p>{pendingApprovalNotice}</p>
              <Link
                href="/approvals"
                onClick={() => onOpenChange(false)}
                className="inline-block font-semibold underline underline-offset-2"
              >
                Open Approval Center →
              </Link>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--foreground)]">
                Workspace
              </label>
              <select
                value={workspaceId}
                disabled={Boolean(editingBudget)}
                onChange={(e) => {
                  setWorkspaceId(e.target.value);
                  setProjectId("");
                }}
                className={SELECT_CONTROL_CLASS}
                required
              >
                {writableWorkspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.kind === "personal" ? "Personal" : "Company"})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--foreground)]">
                Budget Type
              </label>
              <select
                value={budgetKind}
                disabled={Boolean(editingBudget)}
                onChange={(e) => setBudgetKind(e.target.value as BudgetKind)}
                className={SELECT_CONTROL_CLASS}
              >
                <option value="expense_limit">{BUDGET_KIND_LABELS.expense_limit}</option>
                <option value="income_target">{BUDGET_KIND_LABELS.income_target}</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--foreground)]">
                Budget Name
              </label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={
                  budgetKind === "income_target"
                    ? "e.g. Monthly Sales Target"
                    : "e.g. Monthly Operations Budget"
                }
                maxLength={160}
                required
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--foreground)]">
                {budgetKind === "income_target" ? "Target Amount (₹)" : "Allocated Limit (₹)"}
              </label>
              <Input
                type="number"
                step="0.01"
                min="1"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="50000"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--foreground)]">
                Budget Scope
              </label>
              <select
                value={scopeType}
                onChange={(e) => setScopeType(e.target.value as BudgetScopeType)}
                className={SELECT_CONTROL_CLASS}
              >
                <option value="overall">Overall Workspace</option>
                <option value="category">Category Specific</option>
                <option value="project">Project Specific</option>
              </select>
            </div>

            {scopeType === "category" && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  Category
                </label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                  required
                >
                  {availableCategories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {scopeType === "project" && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  Project
                </label>
                <select
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                  required
                >
                  <option value="">
                    {scopedProjects.length === 0
                      ? "No projects in this workspace"
                      : "Select project..."}
                  </option>
                  {scopedProjects.map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {pr.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--foreground)]">
                Period
              </label>
              <select
                value={periodType}
                onChange={(e) => {
                  const next = e.target.value as BudgetPeriodType;
                  setPeriodType(next);
                  if (next === "custom") setIsRecurring(false);
                }}
                className={SELECT_CONTROL_CLASS}
              >
                <option value="monthly">Monthly</option>
                <option value="quarterly">Quarterly</option>
                <option value="yearly">Yearly</option>
                <option value="custom">Custom Range</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--foreground)]">
                {periodType === "custom" ? "Start Date" : "Period Date (IST)"}
              </label>
              <Input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                required
              />
            </div>

            {periodType === "custom" ? (
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  End Date
                </label>
                <Input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  required
                />
              </div>
            ) : (
              <div className="flex items-end pb-2">
                <label className="flex items-center gap-2 text-xs text-[var(--foreground)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isRecurring}
                    onChange={(e) => setIsRecurring(e.target.checked)}
                    className="h-4 w-4 rounded border-[var(--border-strong)]"
                  />
                  Auto-advance period
                </label>
              </div>
            )}
          </div>

          {previewPeriod.ok && (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)]/70 px-3 py-2 text-[11px] text-[var(--muted-foreground)]">
              IST Window:{" "}
              <strong className="text-[var(--foreground)]">
                {previewPeriod.label}
              </strong>{" "}
              ({previewPeriod.startDate} to {previewPeriod.endDate})
            </div>
          )}

          {budgetKind === "expense_limit" && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--foreground)]">
                Alert Thresholds (% Used)
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                {THRESHOLD_PRESETS.map((th) => {
                  const active = thresholds.includes(th);
                  return (
                    <button
                      key={th}
                      type="button"
                      onClick={() => toggleThreshold(th)}
                      className={cn(
                        "rounded-lg border px-2.5 py-1 text-xs font-semibold tabular-nums transition-colors cursor-pointer",
                        active
                          ? "border-[var(--primary)] bg-[#FCEBF3] text-[var(--foreground)]"
                          : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)]",
                      )}
                    >
                      {th}%
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--foreground)]">
              Notes (optional)
            </label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              maxLength={2000}
              placeholder="Guidelines, assumptions, or approval notes..."
              className="w-full rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--foreground)] focus-visible:border-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25231F]/15"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            {pendingApprovalNotice ? (
              <Button type="button" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChange(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving
                    ? "Saving..."
                    : editingBudget
                      ? "Save Changes"
                      : "Create Budget"}
                </Button>
              </>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
