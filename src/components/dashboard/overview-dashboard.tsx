"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  Circle,
  Clock,
  Lock,
  Phone,
  Plus,
  Receipt,
  Scale,
  User,
} from "lucide-react";
import {
  BackgroundSyncBanner,
  ModuleCacheSync,
  useCachedModuleSnapshot,
} from "@/components/cache/module-cache-bridge";
import { CashFlowChart } from "@/components/dashboard/cash-flow-chart";
import { MetricCard } from "@/components/dashboard/metric-card";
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
import { Input } from "@/components/ui/input";
import { useWorkspace } from "@/context/workspace-context";
import { updateTaskStatusAction } from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import type { DashboardSummaryData } from "@/lib/data/business-queries";
import { isSettledPaymentStatus } from "@/lib/finance/financial-rules";
import { formatCurrency, formatHeaderDate, getGreeting } from "@/lib/format";
import {
  getTransactionStatusBadgeVariant,
  MODULE_ICON_TONES,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import type { DateRangePreset } from "@/types/workspace";

const PERIOD_OPTIONS: { id: DateRangePreset; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "week", label: "This Week" },
  { id: "month", label: "This Month" },
  { id: "last_month", label: "Last Month" },
  { id: "year", label: "This Year" },
  { id: "custom", label: "Custom" },
];

const emptySubscribe = () => () => {};

function deltaLabel(current: number, previous: number, periodLabel: string) {
  if (previous === 0) {
    return `${periodLabel} · ${current === 0 ? "No prior entries" : "New activity"}`;
  }
  const pct = Math.round(((current - previous) / previous) * 100);
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct}% vs prior period`;
}

function formatShortTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
  }).format(d);
}

export function OverviewDashboard({
  summary,
  schemaPending,
  errorMessage,
  activePreset,
  customFrom,
  customTo,
}: {
  summary: DashboardSummaryData;
  schemaPending: boolean;
  errorMessage?: string;
  activePreset: DateRangePreset;
  customFrom: string;
  customTo: string;
}) {
  const router = useRouter();
  const { user, workspaces, activeWorkspace, openQuickCapture } = useWorkspace();

  const isClient = React.useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
  const now = isClient ? new Date() : null;
  const greeting = now ? getGreeting(now.getHours()) : "Welcome back";
  const dateString = now ? formatHeaderDate(now) : "";

  const [fromInput, setFromInput] = React.useState(customFrom);
  const [toInput, setToInput] = React.useState(customTo);
  const [togglingTaskId, setTogglingTaskId] = React.useState<string | null>(
    null,
  );

  const companyCount = workspaces.filter((w) => w.kind === "company").length;
  const hasAnyFinancials =
    summary.receivedInPeriod > 0 ||
    summary.paidInPeriod > 0 ||
    summary.pendingTxCount > 0 ||
    summary.recentTransactions.length > 0 ||
    summary.totalReceivables > 0 ||
    summary.totalPayables > 0;

  function applyPreset(preset: DateRangePreset) {
    if (preset === "custom") {
      router.push("/?period=custom");
      return;
    }
    router.push(`/?period=${preset}`);
  }

  function applyCustomRange(e: React.FormEvent) {
    e.preventDefault();
    if (!fromInput || !toInput) return;
    router.push(
      `/?period=custom&from=${encodeURIComponent(
        fromInput,
      )}&to=${encodeURIComponent(toInput)}`,
    );
  }

  async function handleToggleTask(
    taskId: string,
    workspaceId: string,
    currentStatus: string,
  ) {
    setTogglingTaskId(taskId);
    const nextStatus = currentStatus === "completed" ? "pending" : "completed";
    await updateTaskStatusAction(taskId, workspaceId, nextStatus);
    invalidateModulesForDomain("task");
    setTogglingTaskId(null);
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <section className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
              {greeting}, {user.fullName}
            </h1>
            <Badge
              variant={
                activeWorkspace.kind === "personal"
                  ? "info"
                  : activeWorkspace.kind === "consolidated"
                    ? "yellow"
                    : "neutral"
              }
            >
              {activeWorkspace.kind === "personal" && (
                <Lock className="h-3 w-3" />
              )}
              {activeWorkspace.name}
            </Badge>
          </div>
          <p className="mt-1 text-xs sm:text-sm text-[var(--muted-foreground)]">
            {dateString ? `${dateString} · ` : ""}
            {activeWorkspace.kind === "consolidated"
              ? `Consolidated across ${companyCount} ${
                  companyCount === 1 ? "company" : "companies"
                } (excludes Personal)`
              : activeWorkspace.industryOrSubtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          <Link
            href="/people"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <User className="h-3.5 w-3.5" />
            People
          </Link>
          <Button
            size="sm"
            variant="outline"
            onClick={() => openQuickCapture("money_in")}
          >
            <ArrowDownLeft className="h-3.5 w-3.5 text-[var(--money-in-accent)]" />
            Money In
          </Button>
          <Button size="sm" onClick={() => openQuickCapture("money_out")}>
            <Plus className="h-3.5 w-3.5 text-[var(--sidebar-accent)]" />
            Money Out
          </Button>
        </div>
      </section>

      {(schemaPending || errorMessage) && (
        <SchemaPendingNotice
          moduleName="Dashboard & Ledger"
          schemaPending={schemaPending}
          errorMessage={errorMessage}
          onRetry={() => router.refresh()}
        />
      )}

      {/* Reporting Period Filter */}
      <section className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex w-full sm:w-auto items-center gap-1 overflow-x-auto rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-1">
          {PERIOD_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => applyPreset(opt.id)}
              className={cn(
                "shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
                activePreset === opt.id
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)] hover:text-[var(--foreground)]",
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {activePreset === "custom" && (
          <form
            onSubmit={applyCustomRange}
            className="flex flex-wrap items-center gap-2"
          >
            <Input
              type="date"
              value={fromInput}
              onChange={(e) => setFromInput(e.target.value)}
              className="h-8 w-auto text-xs"
              aria-label="From date"
            />
            <span className="text-xs text-[var(--muted-foreground)]">to</span>
            <Input
              type="date"
              value={toInput}
              onChange={(e) => setToInput(e.target.value)}
              className="h-8 w-auto text-xs"
              aria-label="To date"
            />
            <Button type="submit" size="sm" variant="secondary">
              Apply
            </Button>
          </form>
        )}
      </section>

      {/* Primary Financial Summary Strip: 2-col row (In/Out) -> full-width Net -> 2-col row (Rec/Pay) on 390px mobile, 5-col on lg+ */}
      <section
        aria-label="Financial summary"
        className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-5"
      >
        <Link href="/money?tab=money_in" className="block group">
          <MetricCard
            label={`Money Received (${summary.periodLabel})`}
            amount={summary.receivedInPeriod}
            sublabel={deltaLabel(
              summary.receivedInPeriod,
              summary.prevReceivedInPeriod,
              summary.periodLabel,
            )}
            tone="positive"
            icon={<ArrowDownLeft className="h-3.5 w-3.5 sm:h-4 sm:w-4" />}
            className="h-full"
          />
        </Link>
        <Link href="/money?tab=money_out" className="block group">
          <MetricCard
            label={`Money Paid (${summary.periodLabel})`}
            amount={summary.paidInPeriod}
            sublabel={deltaLabel(
              summary.paidInPeriod,
              summary.prevPaidInPeriod,
              summary.periodLabel,
            )}
            tone="negative"
            icon={<ArrowUpRight className="h-3.5 w-3.5 sm:h-4 sm:w-4" />}
            className="h-full"
          />
        </Link>
        <Link
          href="/money"
          className="col-span-2 lg:col-span-1 block group"
        >
          <MetricCard
            label={`Net Cash Flow (${summary.periodLabel})`}
            amount={summary.netCashFlow}
            sublabel="Actual received minus paid (not profit)"
            tone="neutral"
            icon={<Scale className="h-3.5 w-3.5 sm:h-4 sm:w-4" />}
            className="h-full"
          />
        </Link>
        <Link href="/money?tab=receivables" className="block group">
          <MetricCard
            label="Receivables"
            amount={summary.totalReceivables}
            sublabel={`${summary.receivablesCount} open ${
              summary.receivablesCount === 1 ? "item" : "items"
            } to collect`}
            tone="yellow"
            icon={<Receipt className="h-3.5 w-3.5 sm:h-4 sm:w-4" />}
            className="h-full"
          />
        </Link>
        <Link href="/money?tab=payables" className="block group">
          <MetricCard
            label="Payables"
            amount={summary.totalPayables}
            sublabel={`${summary.payablesCount} pending ${
              summary.payablesCount === 1 ? "due" : "dues"
            }`}
            tone="lavender"
            icon={<Clock className="h-3.5 w-3.5 sm:h-4 sm:w-4" />}
            className="h-full"
          />
        </Link>
      </section>

      {/* Pending Payments Notice (strictly separated from actual cash flow) */}
      {(summary.pendingInTotal > 0 ||
        summary.pendingOutTotal > 0 ||
        summary.pendingTxCount > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[var(--pending-border)] bg-[var(--pending-bg)] px-4 py-2.5 text-xs text-[var(--pending-text)]">
          <div className="flex items-center gap-2">
            <Clock className="h-3.5 w-3.5 shrink-0 text-[var(--pending-accent)]" />
            <span>
              <strong className="font-semibold text-[var(--foreground)]">
                Pending Payments ({summary.pendingTxCount})
              </strong>{" "}
              — Excluded from actual cash flow until marked recorded, proof
              attached, or reconciled.
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-4 tabular-nums font-medium">
            <span className="text-[var(--money-in-text)]">
              Pending In: {formatCurrency(summary.pendingInTotal)}
            </span>
            <span className="text-[var(--money-out-text)]">
              Pending Out: {formatCurrency(summary.pendingOutTotal)}
            </span>
            <Link
              href="/money"
              className="font-semibold text-[var(--foreground)] underline underline-offset-2"
            >
              Review in Money →
            </Link>
          </div>
        </div>
      )}

      {/* Compact Empty Financial Prompt when zero transactions exist */}
      {!hasAnyFinancials && !schemaPending && (
        <Card tone="subtle" className="px-5 py-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-0.5">
              <h2 className="text-sm font-semibold text-[var(--foreground)]">
                Your financial ledger is ready
              </h2>
              <p className="text-xs text-[var(--muted-foreground)]">
                {companyCount === 0 && activeWorkspace.kind === "consolidated"
                  ? "Create your first company workspace, then record money received or paid."
                  : "Record your first payment or expense to start tracking cash flow."}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {companyCount === 0 && (
                <Link
                  href="/companies"
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  <Building2 className="h-3.5 w-3.5" />
                  Add Company
                </Link>
              )}
              <Button size="sm" onClick={() => openQuickCapture("money_out")}>
                <Plus className="h-3.5 w-3.5 text-[var(--sidebar-accent)]" />
                Record Money Out
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* Cash Flow Overview + Recent Transactions */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <CashFlowChart
            data={summary.monthlyCashFlow}
            workspaceName={activeWorkspace.name}
          />
        </div>

        {/* Recent Transactions */}
        <Card className="flex flex-col">
          <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
            <div>
              <CardTitle>Recent Transactions</CardTitle>
              <CardDescription>Latest inflows & outflows</CardDescription>
            </div>
            <Link
              href="/money"
              className={cn(
                buttonVariants({ variant: "ghost", size: "sm" }),
                "text-xs",
              )}
            >
              View all
            </Link>
          </CardHeader>
          <CardContent className="flex-1 pt-3 divide-y divide-[var(--border)]">
            {summary.recentTransactions.length === 0 ? (
              <div className="py-8 text-center text-xs text-[var(--muted-foreground)]">
                No transactions recorded for this scope yet.
              </div>
            ) : (
              summary.recentTransactions.map((tx) => (
                <Link
                  key={tx.id}
                  href={`/money/${tx.id}`}
                  className="flex items-start justify-between gap-3 py-2.5 first:pt-1 last:pb-1 hover:bg-[var(--surface-subtle)]/70 rounded-lg px-1.5 -mx-1.5 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold text-[var(--foreground)]">
                      {tx.personName ?? tx.purpose}
                    </div>
                    <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                      {tx.purpose}
                      {activeWorkspace.kind === "consolidated"
                        ? ` · ${tx.workspaceName}`
                        : ""}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--muted-foreground)]">
                      <span>
                        {formatShortTimestamp(tx.transactionDate)} ·{" "}
                        {tx.paymentMethod.replace("_", " ").toUpperCase()}
                      </span>
                      {!isSettledPaymentStatus(tx.status) && (
                        <Badge
                          variant={getTransactionStatusBadgeVariant(tx.status)}
                          className="h-4 px-1.5 text-[9px]"
                        >
                          {tx.status.replace("_", " ")}
                        </Badge>
                      )}
                    </div>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 text-xs font-semibold tabular-nums",
                      tx.status === "cancelled"
                        ? "text-[var(--cancelled-text)] line-through"
                        : tx.direction === "in"
                          ? "text-[var(--money-in-text)]"
                          : "text-[var(--money-out-text)]",
                    )}
                  >
                    {tx.direction === "in" ? "+" : "-"}
                    {formatCurrency(tx.amount)}
                  </span>
                </Link>
              ))
            )}
          </CardContent>
        </Card>
      </section>

      {/* Receivables/Payables, Follow-ups, and Upcoming Tasks */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* Receivables & Payables */}
        <Card className="flex flex-col">
          <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
            <div>
              <CardTitle>Receivables & Payables</CardTitle>
              <CardDescription>Open balances & upcoming dues</CardDescription>
            </div>
            <Link
              href="/money?tab=receivables"
              className={cn(
                buttonVariants({ variant: "ghost", size: "sm" }),
                "text-xs",
              )}
            >
              Open Money
            </Link>
          </CardHeader>
          <CardContent className="pt-3 divide-y divide-[var(--border)]">
            {summary.openObligations.length === 0 ? (
              <div className="py-8 text-center text-xs text-[var(--muted-foreground)]">
                No open receivables or payables.
              </div>
            ) : (
              summary.openObligations.map((ob) => (
                <Link
                  key={ob.id}
                  href={`/money?tab=${
                    ob.direction === "receivable" ? "receivables" : "payables"
                  }`}
                  className="flex items-start justify-between gap-2 py-2.5 first:pt-1 last:pb-1 hover:bg-[var(--surface-subtle)]/70 rounded-lg px-1.5 -mx-1.5"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold text-[var(--foreground)]">
                      {ob.title}
                    </div>
                    <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                      {ob.personName ?? ob.workspaceName}
                      {ob.dueDate ? ` · Due ${ob.dueDate}` : ""}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div
                      className={cn(
                        "text-xs font-semibold tabular-nums",
                        ob.direction === "receivable"
                          ? "text-[var(--receivable-text)]"
                          : "text-[var(--payable-text)]",
                      )}
                    >
                      {formatCurrency(ob.remainingAmount)}
                    </div>
                    <Badge
                      variant={ob.direction === "receivable" ? "yellow" : "lavender"}
                      className="mt-0.5 text-[9px] px-1.5 h-4"
                    >
                      {ob.direction}
                    </Badge>
                  </div>
                </Link>
              ))
            )}
          </CardContent>
        </Card>

        {/* Follow-ups Due Today & Overdue */}
        <Card className="flex flex-col">
          <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
            <div>
              <CardTitle>Follow-ups</CardTitle>
              <CardDescription>Due today & overdue callbacks</CardDescription>
            </div>
            <Link
              href="/leads"
              className={cn(
                buttonVariants({ variant: "ghost", size: "sm" }),
                "text-xs",
              )}
            >
              All Leads
            </Link>
          </CardHeader>
          <CardContent className="pt-3 space-y-2.5">
            {summary.overdueFollowUps.length === 0 &&
            summary.followUpsDueToday.length === 0 ? (
              <div className="py-8 text-center text-xs text-[var(--muted-foreground)]">
                No follow-ups overdue or due today.
              </div>
            ) : (
              <>
                {summary.overdueFollowUps.slice(0, 3).map((lead) => (
                  <Link
                    key={lead.id}
                    href={`/leads/${lead.id}`}
                    className="block rounded-xl border border-[var(--money-out-border)] bg-[var(--money-out-bg)] p-2.5 hover:brightness-[0.98]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold text-[var(--foreground)]">
                        {lead.leadName}
                      </span>
                      <Badge variant="negative" className="text-[10px]">
                        <AlertCircle className="h-2.5 w-2.5" />
                        Overdue
                      </Badge>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[11px] text-[var(--money-out-text)]">
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <Phone className="h-3 w-3" />
                        {lead.mobile ?? "No phone"}
                      </span>
                      <span>{formatShortTimestamp(lead.nextFollowUpAt!)}</span>
                    </div>
                  </Link>
                ))}
                {summary.followUpsDueToday.slice(0, 3).map((lead) => (
                  <Link
                    key={lead.id}
                    href={`/leads/${lead.id}`}
                    className="block rounded-xl border border-[#F1B6D2] bg-[#FCEBF3] p-2.5 hover:brightness-[0.98]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold text-[var(--foreground)]">
                        {lead.leadName}
                      </span>
                      <Badge variant="pink" className="text-[10px]">
                        Today
                      </Badge>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[11px] text-[#6E2E4E]">
                      <span className="truncate">
                        {lead.interest ?? lead.workspaceName}
                      </span>
                      <span>{lead.mobile ?? ""}</span>
                    </div>
                  </Link>
                ))}
              </>
            )}
          </CardContent>
        </Card>

        {/* Upcoming Tasks */}
        <Card className="flex flex-col">
          <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
            <div>
              <CardTitle>Upcoming Tasks</CardTitle>
              <CardDescription>Open operational reminders</CardDescription>
            </div>
            <Link
              href="/tasks"
              className={cn(
                buttonVariants({ variant: "ghost", size: "sm" }),
                "text-xs",
              )}
            >
              All Tasks
            </Link>
          </CardHeader>
          <CardContent className="pt-3 space-y-2">
            {summary.upcomingTasks.length === 0 ? (
              <div className="py-8 text-center text-xs text-[var(--muted-foreground)]">
                No pending tasks.
              </div>
            ) : (
              summary.upcomingTasks.slice(0, 5).map((task) => (
                <button
                  key={task.id}
                  type="button"
                  disabled={togglingTaskId === task.id}
                  onClick={() =>
                    handleToggleTask(task.id, task.workspaceId, task.status)
                  }
                  className="flex w-full items-start gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/75 p-2.5 text-left transition-colors hover:border-[var(--money-in-border)] hover:bg-[var(--money-in-bg)]/50 cursor-pointer"
                >
                  {task.status === "completed" ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--money-in-accent)]" />
                  ) : (
                    <Circle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-[var(--foreground)]">
                      {task.title}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--muted-foreground)]">
                      <span>
                        {task.dueAt
                          ? `Due ${formatShortTimestamp(task.dueAt)}`
                          : "No due date"}
                      </span>
                      <span>·</span>
                      <span>{task.workspaceName}</span>
                    </div>
                  </div>
                </button>
              ))
            )}
          </CardContent>
        </Card>
      </section>

      {/* Recent People & Recent Business Activity */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
            <div>
              <CardTitle>Recent People</CardTitle>
              <CardDescription>
                Latest contacts added in this scope
              </CardDescription>
            </div>
            <Link
              href="/people"
              className={cn(
                buttonVariants({ variant: "ghost", size: "sm" }),
                "text-xs",
              )}
            >
              People Directory
            </Link>
          </CardHeader>
          <CardContent className="pt-3 divide-y divide-[var(--border)]">
            {summary.recentPeople.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--muted-foreground)]">
                No contacts added yet.
              </div>
            ) : (
              summary.recentPeople.map((person) => (
                <Link
                  key={person.id}
                  href={`/people/${person.id}`}
                  className="flex items-center justify-between gap-3 py-2.5 first:pt-1 last:pb-1 hover:bg-[var(--surface-subtle)]/70 rounded-lg px-1.5 -mx-1.5"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={cn(
                        "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border",
                        MODULE_ICON_TONES.people,
                      )}
                    >
                      <User className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-[var(--foreground)]">
                        {person.fullName}
                      </div>
                      <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                        {person.mobile ?? "No phone"} ·{" "}
                        {person.roles[0]?.replace("_", " ")}
                      </div>
                    </div>
                  </div>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
                </Link>
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
            <div>
              <CardTitle>Recent Business Activity</CardTitle>
              <CardDescription>Audit trail of recent changes</CardDescription>
            </div>
            <Link
              href="/activity"
              className={cn(
                buttonVariants({ variant: "ghost", size: "sm" }),
                "text-xs",
              )}
            >
              Audit Log
            </Link>
          </CardHeader>
          <CardContent className="pt-3 divide-y divide-[var(--border)]">
            {summary.recentActivity.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--muted-foreground)]">
                No recent audit activity in this scope.
              </div>
            ) : (
              summary.recentActivity.map((act) => (
                <div
                  key={act.id}
                  className="flex items-center justify-between gap-3 py-2.5 first:pt-1 last:pb-1 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--payable-accent)]" />
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[var(--foreground)]">
                        {act.summary || act.actionLabel}
                      </div>
                      <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                        {act.actorDisplayName} · {act.workspaceName ?? "Workspace"}
                      </div>
                    </div>
                  </div>
                  <span className="shrink-0 text-[11px] text-[var(--muted-foreground)] tabular-nums">
                    {formatShortTimestamp(act.createdAt)}
                  </span>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </section>
    </div>
  );
}

export function DashboardCacheSync({
  data,
  schemaPending,
  errorMessage,
  variantKey,
}: {
  data: DashboardSummaryData;
  schemaPending: boolean;
  errorMessage?: string;
  variantKey: string;
}) {
  return (
    <ModuleCacheSync
      moduleKey="dashboard"
      variantKey={variantKey}
      data={data}
      schemaPending={schemaPending}
      errorMessage={errorMessage}
    />
  );
}

export function DashboardCachedFallback({
  activePreset = "month",
  customFrom = "",
  customTo = "",
}: {
  activePreset?: DateRangePreset;
  customFrom?: string;
  customTo?: string;
}) {
  const variantKey = `${activePreset}|${customFrom}|${customTo}`;
  const cached = useCachedModuleSnapshot<DashboardSummaryData>(
    "dashboard",
    variantKey,
  );
  if (!cached) {
    return (
      <InlineRoutePendingState
        title="Overview"
        description="Loading cash flow, obligations, and tasks..."
      />
    );
  }
  return (
    <>
      <BackgroundSyncBanner />
      <OverviewDashboard
        summary={cached.data}
        schemaPending={cached.schemaPending}
        activePreset={activePreset}
        customFrom={customFrom}
        customTo={customTo}
      />
    </>
  );
}
