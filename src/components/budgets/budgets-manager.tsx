"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Archive,
  Copy,
  ExternalLink,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  RefreshCw,
  Search,
  Target,
  TrendingUp,
  Wallet,
} from "lucide-react";
import {
  BackgroundSyncBanner,
  ModuleCacheSync,
  useCachedModuleSnapshot,
} from "@/components/cache/module-cache-bridge";
import { BudgetFormDialog } from "@/components/budgets/budget-form-dialog";
import { SchemaPendingNotice } from "@/components/feedback/schema-pending-notice";
import {
  EmptyState,
  InlineRoutePendingState,
} from "@/components/feedback/status-states";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useWorkspace } from "@/context/workspace-context";
import {
  advanceRecurringBudgetsAction,
  duplicateBudgetForNextPeriodAction,
  setBudgetStatusAction,
} from "@/lib/actions/business-actions";
import {
  BUDGET_PERIOD_LABELS,
  BUDGET_SCOPE_LABELS,
  type BudgetHealthTone,
  type BudgetScopeType,
  type BudgetStatus,
} from "@/lib/budgets/budget-utils";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import type { BudgetsPageData } from "@/lib/data/business-queries";
import { formatCompactCurrency, formatCurrency } from "@/lib/format";
import {
  COMPACT_SELECT_CLASS,
  MODULE_ICON_TONES,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import type { BudgetRecord } from "@/types/workspace";

function getProgressBarColor(tone: BudgetHealthTone, kind: BudgetRecord["budgetKind"]): string {
  if (kind === "income_target") {
    return "bg-[var(--money-in-accent)]";
  }
  if (tone === "exceeded") return "bg-[var(--money-out-accent)]";
  if (tone === "warning") return "bg-[var(--pending-accent)]";
  return "bg-[var(--money-in-accent)]";
}

function getStatusBadgeVariant(status: BudgetStatus): NonNullable<BadgeProps["variant"]> {
  if (status === "active") return "positive";
  if (status === "paused") return "warning";
  if (status === "completed") return "info";
  return "cancelled";
}

export function BudgetsManager({
  initialData,
  schemaPending,
  errorMessage,
}: {
  initialData: BudgetsPageData;
  schemaPending: boolean;
  errorMessage?: string;
}) {
  const router = useRouter();
  const { workspaces, activeWorkspace, scopedWorkspaceIds } = useWorkspace();

  const [scopeFilter, setScopeFilter] = React.useState<BudgetScopeType | "all">("all");
  const [statusFilter, setStatusFilter] = React.useState<BudgetStatus | "all">("active");
  const [search, setSearch] = React.useState("");
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [advancing, setAdvancing] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [editingBudget, setEditingBudget] = React.useState<BudgetRecord | null>(null);

  const writableWorkspaces = React.useMemo(
    () => workspaces.filter((w) => w.kind !== "consolidated"),
    [workspaces],
  );
  const defaultWorkspaceId =
    activeWorkspace.kind !== "consolidated"
      ? activeWorkspace.id
      : writableWorkspaces[0]?.id ?? "";

  const filteredBudgets = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return initialData.budgets.filter((b) => {
      if (statusFilter !== "all" && b.status !== statusFilter) return false;
      if (scopeFilter !== "all" && b.scopeType !== scopeFilter) return false;
      if (!q) return true;
      return (
        b.name.toLowerCase().includes(q) ||
        b.workspaceName.toLowerCase().includes(q) ||
        (b.category ?? "").toLowerCase().includes(q) ||
        (b.projectName ?? "").toLowerCase().includes(q)
      );
    });
  }, [initialData.budgets, statusFilter, scopeFilter, search]);

  const expenseBudgets = filteredBudgets.filter(
    (b) => b.budgetKind === "expense_limit",
  );
  const incomeTargets = filteredBudgets.filter(
    (b) => b.budgetKind === "income_target",
  );

  async function handleStatusChange(
    b: BudgetRecord,
    nextStatus: BudgetStatus,
  ) {
    setBusyId(b.id);
    setFeedback(null);
    const res = await setBudgetStatusAction({
      budgetId: b.id,
      workspaceId: b.workspaceId,
      status: nextStatus,
    });
    setBusyId(null);
    if (res.status === "error") {
      setFeedback({ type: "error", text: res.message ?? "Action failed." });
      return;
    }
    invalidateModulesForDomain("budget");
    setFeedback({ type: "success", text: res.message ?? "Status updated." });
    router.refresh();
  }

  async function handleDuplicate(b: BudgetRecord) {
    setBusyId(b.id);
    setFeedback(null);
    const res = await duplicateBudgetForNextPeriodAction({
      budgetId: b.id,
      workspaceId: b.workspaceId,
    });
    setBusyId(null);
    if (res.status === "error") {
      setFeedback({ type: "error", text: res.message ?? "Duplicate failed." });
      return;
    }
    invalidateModulesForDomain(
      res.data?.pendingApproval ? "approval" : "budget",
    );
    window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
    setFeedback({ type: "success", text: res.message ?? "Budget duplicated." });
    router.refresh();
  }

  async function handleAdvanceRecurring() {
    setAdvancing(true);
    setFeedback(null);
    const res = await advanceRecurringBudgetsAction(scopedWorkspaceIds);
    setAdvancing(false);
    if (res.status === "error") {
      setFeedback({ type: "error", text: res.message ?? "Unable to advance periods." });
      return;
    }
    invalidateModulesForDomain("budget");
    setFeedback({ type: "success", text: res.message ?? "Recurring periods checked." });
    router.refresh();
  }

  const { portfolio } = initialData;
  const maxSpendTrend = React.useMemo(
    () => Math.max(1, ...initialData.monthlySeries.map((m) => m.paid)),
    [initialData.monthlySeries],
  );

  return (
    <div className="space-y-5">
      {/* Header */}
      <section className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex items-start gap-3">
          <span
            className={cn(
              "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border",
              MODULE_ICON_TONES.budgets,
            )}
          >
            <Wallet className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
              Budgets & Income Targets
            </h1>
            <p className="text-xs sm:text-sm text-[var(--muted-foreground)]">
              Track workspace, category, and project spending limits in real time with IST periods and threshold alerts.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={advancing || schemaPending}
            onClick={() => void handleAdvanceRecurring()}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", advancing && "animate-spin")} />
            Sync Periods
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={schemaPending || writableWorkspaces.length === 0}
            onClick={() => {
              setEditingBudget(null);
              setDialogOpen(true);
            }}
          >
            <Plus className="h-3.5 w-3.5 text-[var(--sidebar-accent)]" />
            New Budget
          </Button>
        </div>
      </section>

      {(schemaPending || errorMessage) && (
        <SchemaPendingNotice
          moduleName="Budgets"
          schemaPending={schemaPending}
          errorMessage={errorMessage}
          onRetry={() => router.refresh()}
        />
      )}

      {feedback && (
        <div
          role="status"
          className={cn(
            "flex items-center justify-between gap-3 rounded-[12px] border px-4 py-2.5 text-xs",
            feedback.type === "error"
              ? "border-[var(--money-out-border)] bg-[var(--money-out-bg)] text-[var(--money-out-text)]"
              : "border-[var(--money-in-border)] bg-[var(--money-in-bg)] text-[var(--money-in-text)]",
          )}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-[11px] font-semibold underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Portfolio KPI Summary Strip (Deduplicated: Overall caps don't double-sum nested category budgets) */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Card className="p-3.5">
          <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
            Active Expense Budgets
          </div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--foreground)]">
            {portfolio.activeExpenseCount}
          </div>
          <div className="text-[11px] text-[var(--muted-foreground)]">
            {portfolio.warningBudgetCount} near limit
          </div>
        </Card>
        <Card className="p-3.5">
          <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
            Allocated Cap
          </div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--foreground)]">
            {formatCurrency(portfolio.allocatedExpenseHeadline)}
          </div>
          <div className="text-[11px] text-[var(--muted-foreground)]">
            Deduplicated per workspace
          </div>
        </Card>
        <Card className="p-3.5">
          <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
            Settled Spending
          </div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--money-out-text)]">
            {formatCurrency(portfolio.actualExpenseHeadline)}
          </div>
          <div className="text-[11px] text-[var(--muted-foreground)]">
            Remaining: {formatCurrency(portfolio.remainingExpenseHeadline)}
          </div>
        </Card>
        <Card className="p-3.5">
          <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
            Over-Budget Alerts
          </div>
          <div
            className={cn(
              "mt-1 text-xl font-semibold tabular-nums",
              portfolio.overBudgetCount > 0
                ? "text-[var(--money-out-text)]"
                : "text-[var(--foreground)]",
            )}
          >
            {portfolio.overBudgetCount}
          </div>
          <div className="text-[11px] text-[var(--muted-foreground)]">
            ≥100% spent
          </div>
        </Card>
        <Card className="col-span-2 lg:col-span-1 p-3.5">
          <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
            Income Targets ({portfolio.activeIncomeTargetCount})
          </div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--money-in-text)]">
            {portfolio.targetIncomeTotal > 0
              ? `${portfolio.incomeAchievementPct}%`
              : "—"}
          </div>
          <div className="text-[11px] text-[var(--muted-foreground)] truncate">
            {formatCompactCurrency(portfolio.actualIncomeTotal)} /{" "}
            {formatCompactCurrency(portfolio.targetIncomeTotal)}
          </div>
        </Card>
      </section>

      {/* Monthly Spend Trend Strip */}
      {initialData.monthlySeries.length > 0 && (
        <Card>
          <CardHeader className="border-b border-[var(--border)] pb-2.5 flex flex-row items-center justify-between">
            <div>
              <CardTitle className="text-sm">6-Month Outflow Trend</CardTitle>
              <CardDescription>
                Monthly settled Money Out baseline across {activeWorkspace.name}
              </CardDescription>
            </div>
            <Link
              href="/reports"
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--foreground)] hover:underline"
            >
              <TrendingUp className="h-3.5 w-3.5" />
              Full Reports
            </Link>
          </CardHeader>
          <CardContent className="pt-3 grid grid-cols-6 gap-2 items-end h-[96px]">
            {initialData.monthlySeries.map((pt) => {
              const hPct =
                pt.paid > 0
                  ? Math.max(8, Math.round((pt.paid / maxSpendTrend) * 100))
                  : 4;
              return (
                <div
                  key={pt.month}
                  className="flex flex-col items-center justify-end h-full gap-1"
                >
                  <span className="text-[10px] text-[var(--muted-foreground)] tabular-nums">
                    {formatCompactCurrency(pt.paid)}
                  </span>
                  <div className="w-full max-w-[36px] flex-1 flex items-end justify-center">
                    <span
                      className="w-full rounded-t-md bg-[var(--money-out-accent)]/85"
                      style={{ height: `${hPct}%` }}
                    />
                  </div>
                  <span className="text-[10px] font-medium text-[var(--foreground)]">
                    {pt.month}
                  </span>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="relative flex-1 min-w-[210px] max-w-sm">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-[var(--muted-foreground)]" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search budgets, categories, projects..."
            className="h-9 pl-8 text-xs"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={scopeFilter}
            onChange={(e) =>
              setScopeFilter(e.target.value as BudgetScopeType | "all")
            }
            className={COMPACT_SELECT_CLASS}
            aria-label="Filter by budget scope"
          >
            <option value="all">All Scopes</option>
            <option value="overall">Overall Workspace</option>
            <option value="category">Category Budgets</option>
            <option value="project">Project Budgets</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) =>
              setStatusFilter(e.target.value as BudgetStatus | "all")
            }
            className={COMPACT_SELECT_CLASS}
            aria-label="Filter by budget status"
          >
            <option value="active">Active</option>
            <option value="paused">Paused</option>
            <option value="completed">Completed</option>
            <option value="archived">Archived</option>
            <option value="all">All Statuses</option>
          </select>
        </div>
      </div>

      {/* Expense Budgets Grid */}
      {filteredBudgets.length === 0 ? (
        <EmptyState
          icon={<Wallet className="h-5 w-5" />}
          title="No budgets match these filters"
          description="Set monthly, quarterly, yearly, or custom expense caps and income targets across workspaces, categories, and projects."
          actionLabel={
            !schemaPending && writableWorkspaces.length > 0
              ? "Create First Budget"
              : undefined
          }
          onAction={
            !schemaPending && writableWorkspaces.length > 0
              ? () => {
                  setEditingBudget(null);
                  setDialogOpen(true);
                }
              : undefined
          }
        />
      ) : (
        <div className="space-y-6">
          {expenseBudgets.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-sm font-semibold text-[var(--foreground)]">
                Expense Budgets ({expenseBudgets.length})
              </h2>
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                {expenseBudgets.map((b) => (
                  <BudgetCard
                    key={b.id}
                    budget={b}
                    busy={busyId === b.id}
                    onEdit={() => {
                      setEditingBudget(b);
                      setDialogOpen(true);
                    }}
                    onStatusChange={handleStatusChange}
                    onDuplicate={handleDuplicate}
                  />
                ))}
              </div>
            </section>
          )}

          {incomeTargets.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center gap-2">
                <Target className="h-4 w-4 text-[var(--money-in-text)]" />
                <h2 className="text-sm font-semibold text-[var(--foreground)]">
                  Income Targets ({incomeTargets.length})
                </h2>
              </div>
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                {incomeTargets.map((b) => (
                  <BudgetCard
                    key={b.id}
                    budget={b}
                    busy={busyId === b.id}
                    onEdit={() => {
                      setEditingBudget(b);
                      setDialogOpen(true);
                    }}
                    onStatusChange={handleStatusChange}
                    onDuplicate={handleDuplicate}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      <BudgetFormDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        workspaces={workspaces}
        defaultWorkspaceId={defaultWorkspaceId}
        projects={initialData.projects}
        customCategoriesByWorkspace={initialData.customCategoriesByWorkspace}
        editingBudget={editingBudget}
        onSaved={() => router.refresh()}
      />
    </div>
  );
}

function BudgetCard({
  budget,
  busy,
  onEdit,
  onStatusChange,
  onDuplicate,
}: {
  budget: BudgetRecord;
  busy: boolean;
  onEdit: () => void;
  onStatusChange: (b: BudgetRecord, status: BudgetStatus) => void;
  onDuplicate: (b: BudgetRecord) => void;
}) {
  const isIncome = budget.budgetKind === "income_target";
  const barWidth = Math.min(100, Math.max(0, budget.percentUsed));
  const pendingBarWidth = Math.min(100, Math.max(0, budget.percentWithPending));

  return (
    <Card className="p-4 flex flex-col justify-between gap-3">
      <div className="space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant={getStatusBadgeVariant(budget.status)} className="text-[10px]">
                {budget.status}
              </Badge>
              <Badge variant="neutral" className="text-[10px]">
                {BUDGET_SCOPE_LABELS[budget.scopeType]}
              </Badge>
              <Badge variant="lavender" className="text-[10px]">
                {BUDGET_PERIOD_LABELS[budget.periodType]}
                {budget.isRecurring ? " · Auto" : ""}
              </Badge>
              {!isIncome && budget.healthTone === "exceeded" && (
                <Badge variant="negative" className="text-[10px]">
                  <AlertTriangle className="h-2.5 w-2.5" />
                  Over Budget
                </Badge>
              )}
              {!isIncome && budget.healthTone === "warning" && (
                <Badge variant="warning" className="text-[10px]">
                  Near Limit
                </Badge>
              )}
            </div>

            <Link
              href={`/budgets/${budget.id}`}
              className="mt-1.5 block truncate text-sm font-semibold text-[var(--foreground)] hover:underline"
            >
              {budget.name}
            </Link>
            <div className="text-[11px] text-[var(--muted-foreground)]">
              {budget.workspaceName}
              {budget.category ? ` · ${budget.category}` : ""}
              {budget.projectName ? ` · ${budget.projectName}` : ""} ·{" "}
              {budget.startDate} to {budget.endDate}
            </div>
          </div>

          <div className="text-right shrink-0 tabular-nums">
            <div className="text-sm font-semibold text-[var(--foreground)]">
              {budget.percentUsed}%
            </div>
            <div className="text-[10px] text-[var(--muted-foreground)]">
              {isIncome ? "achieved" : "used"}
            </div>
          </div>
        </div>

        {/* Progress Bar (Settled solid + Pending subtle preview) */}
        <div className="space-y-1.5">
          <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)] border border-[var(--border)]">
            {budget.pendingAmount > 0 && (
              <div
                className="absolute inset-y-0 left-0 bg-[var(--pending-accent)]/35 transition-all"
                style={{ width: `${pendingBarWidth}%` }}
              />
            )}
            <div
              className={cn(
                "relative h-full transition-all",
                getProgressBarColor(budget.healthTone, budget.budgetKind),
              )}
              style={{ width: `${barWidth}%` }}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
            <span>
              {isIncome ? "Received" : "Spent"}:{" "}
              <strong
                className={cn(
                  isIncome
                    ? "text-[var(--money-in-text)]"
                    : budget.healthTone === "exceeded"
                      ? "text-[var(--money-out-text)]"
                      : "text-[var(--foreground)]",
                )}
              >
                {formatCurrency(budget.actualAmount)}
              </strong>{" "}
              <span className="text-[var(--muted-foreground)]">
                of {formatCurrency(budget.amount)}
              </span>
            </span>

            {budget.overAmount > 0 && !isIncome ? (
              <span className="font-semibold text-[var(--money-out-text)]">
                +{formatCurrency(budget.overAmount)} over
              </span>
            ) : (
              <span className="text-[var(--muted-foreground)]">
                {formatCurrency(budget.remainingAmount)} remaining
              </span>
            )}
          </div>

          {budget.pendingAmount > 0 && (
            <div className="text-[10px] text-[var(--pending-text)] tabular-nums">
              + {formatCurrency(budget.pendingAmount)} pending/unsettled ({budget.pendingTxCount} tx)
            </div>
          )}
        </div>
      </div>

      {/* Actions */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--border)] pt-2.5">
        <Link
          href={`/budgets/${budget.id}`}
          className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 text-[11px] font-medium text-[var(--foreground)] hover:bg-[var(--surface-hover)]"
        >
          <ExternalLink className="h-3 w-3" />
          Details
        </Link>

        <div className="flex flex-wrap items-center gap-1">
          {budget.status !== "archived" && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={onEdit}
              className="h-7 px-2 text-[11px]"
            >
              <Pencil className="h-3 w-3" />
              Edit
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => onDuplicate(budget)}
            title="Duplicate for next period"
            className="h-7 px-2 text-[11px]"
          >
            <Copy className="h-3 w-3" />
            Duplicate
          </Button>
          {budget.status === "active" && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => onStatusChange(budget, "paused")}
              className="h-7 px-2 text-[11px]"
            >
              <PauseCircle className="h-3 w-3" />
              Pause
            </Button>
          )}
          {budget.status === "paused" && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => onStatusChange(budget, "active")}
              className="h-7 px-2 text-[11px] text-[var(--money-in-text)]"
            >
              <PlayCircle className="h-3 w-3" />
              Resume
            </Button>
          )}
          {budget.status !== "archived" && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => onStatusChange(budget, "archived")}
              className="h-7 px-2 text-[11px] text-[var(--muted-foreground)]"
            >
              <Archive className="h-3 w-3" />
              Archive
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}

export function BudgetsCacheSync({
  data,
  schemaPending,
  errorMessage,
}: {
  data: BudgetsPageData;
  schemaPending: boolean;
  errorMessage?: string;
}) {
  return (
    <ModuleCacheSync
      moduleKey="budgets"
      data={data}
      schemaPending={schemaPending}
      errorMessage={errorMessage}
    />
  );
}

export function BudgetsCachedFallback() {
  const cached = useCachedModuleSnapshot<BudgetsPageData>("budgets");
  if (!cached) {
    return (
      <InlineRoutePendingState
        title="Budgets"
        description="Computing workspace, category, and project budget utilization..."
      />
    );
  }
  return (
    <>
      <BackgroundSyncBanner />
      <BudgetsManager
        initialData={cached.data}
        schemaPending={cached.schemaPending}
      />
    </>
  );
}

