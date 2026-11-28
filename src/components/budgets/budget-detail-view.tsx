"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Archive,
  ArrowLeft,
  Bell,
  Copy,
  PauseCircle,
  Pencil,
  PlayCircle,
  Wallet,
} from "lucide-react";
import { BudgetFormDialog } from "@/components/budgets/budget-form-dialog";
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
import { useWorkspace } from "@/context/workspace-context";
import {
  duplicateBudgetForNextPeriodAction,
  setBudgetStatusAction,
} from "@/lib/actions/business-actions";
import {
  BUDGET_KIND_LABELS,
  BUDGET_PERIOD_LABELS,
  BUDGET_SCOPE_LABELS,
  type BudgetStatus,
} from "@/lib/budgets/budget-utils";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import type { BudgetDetailData } from "@/lib/data/business-queries";
import { formatCurrency } from "@/lib/format";
import {
  getTransactionStatusBadgeVariant,
  MODULE_ICON_TONES,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  }).format(d);
}

export function BudgetDetailView({
  data,
  schemaPending,
  errorMessage,
}: {
  data: BudgetDetailData;
  schemaPending: boolean;
  errorMessage?: string;
}) {
  const router = useRouter();
  const { workspaces } = useWorkspace();
  const [editOpen, setEditOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [feedback, setFeedback] = React.useState<string | null>(null);

  const budget = data.budget;
  if (!budget) {
    return (
      <div className="space-y-4">
        <Link
          href="/budgets"
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Budgets
        </Link>
        {(schemaPending || errorMessage) && (
          <SchemaPendingNotice
            moduleName="Budget Detail"
            schemaPending={schemaPending}
            errorMessage={errorMessage}
            onRetry={() => router.refresh()}
          />
        )}
        <Card className="p-8 text-center text-xs text-[var(--muted-foreground)]">
          This budget was not found or belongs to a workspace outside your active scope.
        </Card>
      </div>
    );
  }

  const isIncome = budget.budgetKind === "income_target";
  const prevDelta = budget.actualAmount - budget.prevActualAmount;

  async function handleStatus(status: BudgetStatus) {
    if (!budget) return;
    setBusy(true);
    const res = await setBudgetStatusAction({
      budgetId: budget.id,
      workspaceId: budget.workspaceId,
      status,
    });
    setBusy(false);
    setFeedback(res.message ?? null);
    invalidateModulesForDomain("budget");
    router.refresh();
  }

  async function handleDuplicate() {
    if (!budget) return;
    setBusy(true);
    const res = await duplicateBudgetForNextPeriodAction({
      budgetId: budget.id,
      workspaceId: budget.workspaceId,
    });
    setBusy(false);
    if (res.status === "success" && res.data?.id) {
      invalidateModulesForDomain("budget");
      router.push(`/budgets/${res.data.id}`);
      return;
    }
    if (res.status === "success" && res.data?.pendingApproval) {
      invalidateModulesForDomain("approval");
      window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
    }
    setFeedback(res.message ?? null);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <span
            className={cn(
              "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border",
              MODULE_ICON_TONES.budgets,
            )}
          >
            <Wallet className="h-5 w-5" />
          </span>
          <div>
            <Link
              href="/budgets"
              className="inline-flex items-center gap-1 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            >
              <ArrowLeft className="h-3 w-3" />
              All Budgets
            </Link>
            <h1 className="mt-0.5 text-xl sm:text-2xl font-semibold text-[var(--foreground)]">
              {budget.name}
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
              <Badge variant="neutral">{BUDGET_KIND_LABELS[budget.budgetKind]}</Badge>
              <Badge variant="lavender">{BUDGET_SCOPE_LABELS[budget.scopeType]}</Badge>
              <Badge variant="yellow">
                {BUDGET_PERIOD_LABELS[budget.periodType]}
                {budget.isRecurring ? " · Auto" : ""}
              </Badge>
              <span>· {budget.workspaceName}</span>
              {budget.category && <span>· {budget.category}</span>}
              {budget.projectName && <span>· {budget.projectName}</span>}
              <span>
                · {budget.startDate} to {budget.endDate}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {budget.status !== "archived" && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => setEditOpen(true)}
            >
              <Pencil className="h-3.5 w-3.5" />
              Edit
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void handleDuplicate()}
          >
            <Copy className="h-3.5 w-3.5" />
            Duplicate Next Period
          </Button>
          {budget.status === "active" && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void handleStatus("paused")}
            >
              <PauseCircle className="h-3.5 w-3.5" />
              Pause
            </Button>
          )}
          {budget.status === "paused" && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void handleStatus("active")}
            >
              <PlayCircle className="h-3.5 w-3.5" />
              Resume
            </Button>
          )}
          {budget.status !== "archived" && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void handleStatus("archived")}
            >
              <Archive className="h-3.5 w-3.5" />
              Archive
            </Button>
          )}
        </div>
      </div>

      {feedback && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] px-4 py-2 text-xs text-[var(--foreground)]">
          {feedback}
        </div>
      )}

      {/* Metrics Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Card className="p-3.5">
          <div className="text-[11px] text-[var(--muted-foreground)]">
            {isIncome ? "Target Income" : "Allocated Limit"}
          </div>
          <div className="mt-1 text-lg font-semibold tabular-nums">
            {formatCurrency(budget.amount)}
          </div>
        </Card>
        <Card className="p-3.5">
          <div className="text-[11px] text-[var(--muted-foreground)]">
            {isIncome ? "Settled Income" : "Settled Spend"}
          </div>
          <div
            className={cn(
              "mt-1 text-lg font-semibold tabular-nums",
              isIncome ? "text-[var(--money-in-text)]" : "text-[var(--money-out-text)]",
            )}
          >
            {formatCurrency(budget.actualAmount)}
          </div>
          <div className="text-[10px] text-[var(--muted-foreground)]">
            {budget.settledTxCount} settled transactions
          </div>
        </Card>
        <Card className="p-3.5">
          <div className="text-[11px] text-[var(--muted-foreground)]">
            {budget.overAmount > 0 && !isIncome ? "Over Budget" : "Remaining"}
          </div>
          <div
            className={cn(
              "mt-1 text-lg font-semibold tabular-nums",
              budget.overAmount > 0 && !isIncome
                ? "text-[var(--money-out-text)]"
                : "text-[var(--foreground)]",
            )}
          >
            {budget.overAmount > 0 && !isIncome
              ? `+${formatCurrency(budget.overAmount)}`
              : formatCurrency(budget.remainingAmount)}
          </div>
        </Card>
        <Card className="p-3.5">
          <div className="text-[11px] text-[var(--muted-foreground)]">
            Utilization
          </div>
          <div className="mt-1 text-lg font-semibold tabular-nums">
            {budget.percentUsed}%
          </div>
          {budget.pendingAmount > 0 && (
            <div className="text-[10px] text-[var(--pending-text)] tabular-nums">
              +{formatCurrency(budget.pendingAmount)} pending
            </div>
          )}
        </Card>
        <Card className="col-span-2 lg:col-span-1 p-3.5">
          <div className="text-[11px] text-[var(--muted-foreground)]">
            Prior Closed Period
          </div>
          <div className="mt-1 text-lg font-semibold tabular-nums">
            {formatCurrency(budget.prevActualAmount)}
          </div>
          {budget.prevActualAmount > 0 && (
            <div className="text-[10px] text-[var(--muted-foreground)] tabular-nums">
              {prevDelta >= 0 ? "+" : ""}
              {formatCurrency(prevDelta)} vs prior
            </div>
          )}
        </Card>
      </div>

      {/* Progress & Notes */}
      <Card className="p-4 space-y-2.5">
        <div className="relative h-3 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)] border border-[var(--border)]">
          <div
            className={cn(
              "h-full transition-all",
              isIncome || budget.healthTone === "normal"
                ? "bg-[var(--money-in-accent)]"
                : budget.healthTone === "warning"
                  ? "bg-[var(--pending-accent)]"
                  : "bg-[var(--money-out-accent)]",
            )}
            style={{ width: `${Math.min(100, budget.percentUsed)}%` }}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--muted-foreground)]">
          <span>
            Alert Thresholds: {budget.alertThresholds.map((t) => `${t}%`).join(", ")}
          </span>
          {budget.notes && <span>Notes: {budget.notes}</span>}
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* Contributing Transactions */}
        <Card className="lg:col-span-2">
          <CardHeader className="border-b border-[var(--border)] pb-3">
            <CardTitle>Contributing Transactions ({data.transactions.length})</CardTitle>
            <CardDescription>
              Matching {budget.startDate} to {budget.endDate} (excludes cancelled & Recycle Bin items)
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-2 divide-y divide-[var(--border)] text-xs">
            {data.transactions.length === 0 ? (
              <p className="py-8 text-center text-[var(--muted-foreground)]">
                No matching transactions recorded during this budget period yet.
              </p>
            ) : (
              data.transactions.map((tx) => (
                <Link
                  key={tx.id}
                  href={`/money/${tx.id}`}
                  className="flex items-center justify-between gap-3 py-2.5 hover:bg-[var(--surface-subtle)]/70 rounded-lg px-2 -mx-2"
                >
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-[var(--foreground)]">
                      {tx.purpose}
                    </div>
                    <div className="text-[11px] text-[var(--muted-foreground)]">
                      {formatShortDate(tx.transactionDate)} ·{" "}
                      {tx.personName ?? tx.category}
                    </div>
                  </div>
                  <div className="text-right shrink-0 space-y-0.5">
                    <div
                      className={cn(
                        "font-semibold tabular-nums",
                        tx.direction === "in"
                          ? "text-[var(--money-in-text)]"
                          : "text-[var(--money-out-text)]",
                      )}
                    >
                      {formatCurrency(tx.amount)}
                    </div>
                    <Badge variant={getTransactionStatusBadgeVariant(tx.status)}>
                      {tx.status.replace("_", " ")}
                    </Badge>
                  </div>
                </Link>
              ))
            )}
          </CardContent>
        </Card>

        {/* Period History + Notifications */}
        <div className="space-y-4">
          <Card>
            <CardHeader className="border-b border-[var(--border)] pb-3">
              <CardTitle>Period History ({data.periods.length})</CardTitle>
              <CardDescription>Historical & active budget windows</CardDescription>
            </CardHeader>
            <CardContent className="pt-2 divide-y divide-[var(--border)] text-xs">
              {data.periods.map((p) => (
                <div key={p.id} className="flex items-center justify-between py-2.5">
                  <div>
                    <div className="font-semibold text-[var(--foreground)]">
                      {p.periodLabel}
                    </div>
                    <div className="text-[10px] text-[var(--muted-foreground)]">
                      {p.periodStart} to {p.periodEnd}
                    </div>
                  </div>
                  <div className="text-right tabular-nums">
                    <div className="font-semibold">
                      {formatCurrency(p.actualAmount ?? 0)} /{" "}
                      {formatCurrency(p.allocatedAmount)}
                    </div>
                    <div className="text-[10px] text-[var(--muted-foreground)]">
                      {p.percentUsed ?? 0}% · {p.status}
                    </div>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="border-b border-[var(--border)] pb-3">
              <CardTitle className="flex items-center gap-1.5">
                <Bell className="h-3.5 w-3.5" />
                Budget Alerts ({data.notifications.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-2 divide-y divide-[var(--border)] text-xs">
              {data.notifications.length === 0 ? (
                <p className="py-5 text-center text-[var(--muted-foreground)]">
                  No threshold alerts triggered yet.
                </p>
              ) : (
                data.notifications.map((n) => (
                  <div key={n.id} className="py-2.5 space-y-0.5">
                    <div className="font-semibold text-[var(--foreground)]">
                      {n.title}
                    </div>
                    {n.body && (
                      <div className="text-[11px] text-[var(--muted-foreground)]">
                        {n.body}
                      </div>
                    )}
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <BudgetFormDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        workspaces={workspaces}
        defaultWorkspaceId={budget.workspaceId}
        projects={data.projects}
        customCategoriesByWorkspace={data.customCategoriesByWorkspace}
        editingBudget={budget}
        onSaved={() => router.refresh()}
      />
    </div>
  );
}

