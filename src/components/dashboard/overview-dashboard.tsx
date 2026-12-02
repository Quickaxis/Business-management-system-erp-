"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlarmClock,
  AlertCircle,
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Bell,
  Building2,
  CheckCircle2,
  Circle,
  Clock,
  Lock,
  Phone,
  Plus,
  Receipt,
  Scale,
  ShieldCheck,
  User,
  Wallet,
  XCircle,
} from "lucide-react";
import {
  BackgroundSyncBanner,
  ModuleCacheSync,
  useCachedModuleSnapshot,
} from "@/components/cache/module-cache-bridge";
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
import { useWorkspace } from "@/context/workspace-context";
import {
  setReminderStatusAction,
  updateTaskStatusAction,
} from "@/lib/actions/business-actions";
import {
  invalidateModulesForDomain,
  readModuleCache,
  writeModuleCache,
} from "@/lib/cache/module-data-cache";
import type { DashboardSummaryData } from "@/lib/data/business-queries";
import { formatCurrency, formatHeaderDate, getGreeting } from "@/lib/format";
import {
  formatReminderIstSchedule,
  NOTIFICATION_CATEGORY_LABELS,
} from "@/lib/notifications/notification-utils";
import { MODULE_ICON_TONES } from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import type { MonthlyCashFlowPoint, TransactionRecord } from "@/types/workspace";

const CashFlowChart = dynamic(
  () =>
    import("@/components/dashboard/cash-flow-chart").then(
      (mod) => mod.CashFlowChart,
    ),
  {
    loading: () => (
      <Card className="p-5">
        <div className="h-[190px] animate-pulse rounded-xl bg-[var(--surface-subtle)]" />
      </Card>
    ),
  },
);

function OverviewCashFlowTrend() {
  const { user, activeWorkspace, scopedWorkspaceIds } = useWorkspace();
  const scopeKey = scopedWorkspaceIds.join(",");

  const [fetched, setFetched] = React.useState<{
    scopeKey: string;
    points: MonthlyCashFlowPoint[];
  } | null>(null);

  const cachedOverviewSeries = useCachedModuleSnapshot<{
    monthlyCashFlow: MonthlyCashFlowPoint[];
  }>("dashboard", "cashflow-6m");

  const cachedMoney = useCachedModuleSnapshot<{
    reporting?: { monthlyCashFlow?: MonthlyCashFlowPoint[] };
  }>("money");

  const resolvedPoints = React.useMemo(() => {
    if (fetched && fetched.scopeKey === scopeKey) {
      return fetched.points;
    }
    if (cachedOverviewSeries?.data?.monthlyCashFlow) {
      return cachedOverviewSeries.data.monthlyCashFlow;
    }
    if (cachedMoney?.data?.reporting?.monthlyCashFlow) {
      return cachedMoney.data.reporting.monthlyCashFlow.slice(-6);
    }
    return null;
  }, [fetched, scopeKey, cachedOverviewSeries, cachedMoney]);

  React.useEffect(() => {
    if (!scopeKey) return;
    const ids = scopeKey.split(",");

    const existingDash = readModuleCache<{
      monthlyCashFlow: MonthlyCashFlowPoint[];
    }>(user.id, activeWorkspace.id, ids, "dashboard", "cashflow-6m");
    if (existingDash?.data?.monthlyCashFlow) return;

    const existingMoney = readModuleCache<{
      reporting?: { monthlyCashFlow?: MonthlyCashFlowPoint[] };
    }>(user.id, activeWorkspace.id, ids, "money");
    if (existingMoney?.data?.reporting?.monthlyCashFlow) return;

    let cancelled = false;
    fetch("/api/money/reporting?seriesOnly=1&months=6", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { monthlyCashFlow?: MonthlyCashFlowPoint[] } | null) => {
        if (cancelled || !json?.monthlyCashFlow) return;
        writeModuleCache(
          user.id,
          activeWorkspace.id,
          ids,
          "dashboard",
          { monthlyCashFlow: json.monthlyCashFlow },
          false,
          "cashflow-6m",
        );
        setFetched({ scopeKey, points: json.monthlyCashFlow });
      })
      .catch(() => {
        // Non-blocking: Overview stays responsive even if chart fetch fails
      });

    return () => {
      cancelled = true;
    };
  }, [user.id, activeWorkspace.id, scopeKey]);

  const headerAction = (
    <Link
      href="/money"
      className={cn(
        buttonVariants({ variant: "ghost", size: "sm" }),
        "h-7 px-2 text-xs font-medium text-[var(--foreground)]",
      )}
    >
      View Financial Reports
      <ArrowRight className="ml-1 h-3 w-3" />
    </Link>
  );

  if (resolvedPoints === null) {
    return (
      <Card className="border-[var(--border)] bg-[var(--surface)] shadow-2xs p-5">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <div className="text-sm font-semibold text-[var(--foreground)]">
              Cash Flow Trend
            </div>
            <div className="text-xs text-[var(--muted-foreground)]">
              Loading 6-month trend...
            </div>
          </div>
          {headerAction}
        </div>
        <div className="h-[156px] animate-pulse rounded-xl bg-[var(--surface-subtle)]" />
      </Card>
    );
  }

  return (
    <CashFlowChart
      compact
      hideTrendToggle
      data={resolvedPoints}
      workspaceName="All Activity"
      headerAction={headerAction}
    />
  );
}

function OverviewRecentPaymentsCard({
  transactions,
}: {
  transactions: TransactionRecord[];
}) {
  const [direction, setDirection] = React.useState<"in" | "out">("in");

  const items = React.useMemo(
    () => transactions.filter((tx) => tx.direction === direction).slice(0, 4),
    [transactions, direction],
  );

  return (
    <Card className="flex h-full flex-col border-[var(--border)] bg-[var(--surface)] shadow-2xs">
      <CardHeader className="flex flex-row items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
        <div>
          <CardTitle className="text-base font-semibold tracking-tight">
            Recent Payments
          </CardTitle>
          <CardDescription className="text-xs">
            Latest inflows &amp; outflows
          </CardDescription>
        </div>
        <Link
          href="/money?tab=transactions"
          className={cn(
            buttonVariants({ variant: "ghost", size: "sm" }),
            "h-7 px-2 text-xs font-medium",
          )}
        >
          View All
        </Link>
      </CardHeader>

      <CardContent className="flex flex-1 flex-col pt-3 space-y-3">
        <div
          role="tablist"
          aria-label="Recent payments filter"
          className="grid grid-cols-2 rounded-[10px] border border-[var(--border)] bg-[var(--surface-subtle)] p-0.5 text-xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={direction === "in"}
            onClick={() => setDirection("in")}
            className={cn(
              "inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 font-medium transition-colors cursor-pointer",
              direction === "in"
                ? "bg-[var(--surface)] text-[var(--money-in-text)] shadow-2xs"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
            )}
          >
            <ArrowDownLeft className="h-3.5 w-3.5" />
            Money Received
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={direction === "out"}
            onClick={() => setDirection("out")}
            className={cn(
              "inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 font-medium transition-colors cursor-pointer",
              direction === "out"
                ? "bg-[var(--surface)] text-[var(--money-out-text)] shadow-2xs"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
            )}
          >
            <ArrowUpRight className="h-3.5 w-3.5" />
            Money Paid
          </button>
        </div>

        <div className="flex-1 divide-y divide-[var(--border)]">
          {items.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--muted-foreground)]">
              No recent {direction === "in" ? "incoming" : "outgoing"} payments
              recorded yet.
            </div>
          ) : (
            items.map((tx) => (
              <Link
                key={tx.id}
                href={`/money/${tx.id}`}
                className="flex items-start justify-between gap-2.5 rounded-lg px-1.5 -mx-1.5 py-2.5 transition-colors hover:bg-[var(--surface-subtle)]"
              >
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-[var(--foreground)]">
                    {tx.personName ?? tx.purpose}
                  </div>
                  <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                    {tx.personName ? `${tx.purpose} · ` : ""}
                    {tx.workspaceName} · {formatShortTimestamp(tx.transactionDate)}
                  </div>
                </div>
                <span
                  className={cn(
                    "shrink-0 text-xs font-semibold tabular-nums",
                    direction === "in"
                      ? "text-[var(--money-in-text)]"
                      : "text-[var(--money-out-text)]",
                  )}
                >
                  {direction === "in" ? "+" : "-"}
                  {formatCurrency(tx.amount)}
                </span>
              </Link>
            ))
          )}
        </div>
      </CardContent>
    </Card>
  );
}

const emptySubscribe = () => () => {};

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
}: {
  summary: DashboardSummaryData;
  schemaPending: boolean;
  errorMessage?: string;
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

  const [togglingTaskId, setTogglingTaskId] = React.useState<string | null>(
    null,
  );
  const [busyReminderId, setBusyReminderId] = React.useState<string | null>(
    null,
  );

  const companyCount = workspaces.filter(
    (w) => w.kind === "company" && w.status !== "suspended",
  ).length;
  const hasAnyFinancials =
    summary.receivedInPeriod > 0 ||
    summary.paidInPeriod > 0 ||
    summary.pendingTxCount > 0 ||
    summary.recentTransactions.length > 0 ||
    summary.totalReceivables > 0 ||
    summary.totalPayables > 0;

  async function handleToggleTask(
    taskId: string,
    workspaceId: string,
    currentStatus: string,
  ) {
    setTogglingTaskId(taskId);
    const nextStatus = currentStatus === "completed" ? "pending" : "completed";
    await updateTaskStatusAction(taskId, workspaceId, nextStatus);
    invalidateModulesForDomain("task");
    window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
    setTogglingTaskId(null);
    router.refresh();
  }

  async function handleQuickReminderStatus(
    reminderId: string,
    workspaceId: string,
    status: "completed" | "dismissed",
  ) {
    setBusyReminderId(reminderId);
    await setReminderStatusAction({ reminderId, workspaceId, status });
    invalidateModulesForDomain("reminder");
    window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
    setBusyReminderId(null);
    router.refresh();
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
                    ? "neutral"
                    : "neutral"
              }
            >
              {activeWorkspace.kind === "personal" && (
                <Lock className="h-3 w-3" />
              )}
              {activeWorkspace.kind === "consolidated"
                ? "All Activity"
                : activeWorkspace.name}
            </Badge>
          </div>
          <p className="mt-1 text-xs sm:text-sm text-[var(--muted-foreground)]">
            {dateString ? `${dateString} · ` : ""}
            {activeWorkspace.kind === "consolidated"
              ? `General + ${companyCount} ${
                  companyCount === 1 ? "company" : "companies"
                } included`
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

      {/* Primary Financial Summary Strip (5 Monthly KPI Cards) */}
      <section
        aria-label="Financial summary"
        className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-5"
      >
        <Link href="/money?tab=money_in" className="block group">
          <MetricCard
            label={`Money Received (${summary.periodLabel})`}
            amount={summary.receivedInPeriod}
            sublabel={
              summary.prevReceivedInPeriod === 0
                ? `${summary.periodLabel} · ${
                    summary.receivedInPeriod === 0
                      ? "No prior entries"
                      : "New activity"
                  }`
                : `${
                    Math.round(
                      ((summary.receivedInPeriod -
                        summary.prevReceivedInPeriod) /
                        summary.prevReceivedInPeriod) *
                        100,
                    ) > 0
                      ? "+"
                      : ""
                  }${Math.round(
                    ((summary.receivedInPeriod -
                      summary.prevReceivedInPeriod) /
                      summary.prevReceivedInPeriod) *
                      100,
                  )}% vs prior period`
            }
            tone="positive"
            icon={<ArrowDownLeft className="h-3.5 w-3.5 sm:h-4 sm:w-4" />}
            className="h-full"
          />
        </Link>
        <Link href="/money?tab=money_out" className="block group">
          <MetricCard
            label={`Money Paid (${summary.periodLabel})`}
            amount={summary.paidInPeriod}
            sublabel={
              summary.prevPaidInPeriod === 0
                ? `${summary.periodLabel} · ${
                    summary.paidInPeriod === 0
                      ? "No prior entries"
                      : "New activity"
                  }`
                : `${
                    Math.round(
                      ((summary.paidInPeriod - summary.prevPaidInPeriod) /
                        summary.prevPaidInPeriod) *
                        100,
                    ) > 0
                      ? "+"
                      : ""
                  }${Math.round(
                    ((summary.paidInPeriod - summary.prevPaidInPeriod) /
                      summary.prevPaidInPeriod) *
                      100,
                  )}% vs prior period`
            }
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
            sublabel="Actual received minus paid"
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
                  ? "Record money received or paid under General, or add a company anytime."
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

      {/* Two-Column Financial Section: Cash Flow Trend (~67%) + Recent Payments (~33%) */}
      <section
        aria-label="Cash flow and recent payments"
        className="grid grid-cols-1 gap-4 lg:grid-cols-12 items-stretch"
      >
        <div className="lg:col-span-8">
          <OverviewCashFlowTrend />
        </div>
        <div className="lg:col-span-4">
          <OverviewRecentPaymentsCard transactions={summary.recentTransactions} />
        </div>
      </section>

      {/* Notifications & Upcoming Reminders Strip */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="flex flex-col">
          <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-[#6E2E4E]" />
              <div>
                <CardTitle className="flex items-center gap-2">
                  <span>Alerts & Notifications</span>
                  {summary.unreadNotificationCount > 0 && (
                    <Badge variant="negative" className="h-4 px-1.5 text-[10px]">
                      {summary.unreadNotificationCount} unread
                    </Badge>
                  )}
                </CardTitle>
                <CardDescription>
                  Financial dues, recurring runs & operational alerts
                </CardDescription>
              </div>
            </div>
            <Link
              href="/notifications"
              className={cn(
                buttonVariants({ variant: "ghost", size: "sm" }),
                "text-xs",
              )}
            >
              Open Center
            </Link>
          </CardHeader>
          <CardContent className="pt-3 space-y-2">
            {summary.notificationsSchemaPending ? (
              <div className="rounded-xl border border-[var(--pending-border)] bg-[var(--pending-bg)] p-3 text-xs text-[var(--pending-text)]">
                Notifications table awaits migration 012. Existing dashboard metrics remain active.
              </div>
            ) : summary.recentNotifications.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--muted-foreground)]">
                All caught up — no active alerts in this scope.
              </div>
            ) : (
              summary.recentNotifications.slice(0, 4).map((notif) => (
                <Link
                  key={notif.id}
                  href={notif.actionHref}
                  className={cn(
                    "flex items-start justify-between gap-2.5 rounded-xl border border-[var(--border)] p-2.5 transition-colors hover:bg-[var(--surface-subtle)]",
                    !notif.isRead && "bg-[var(--surface-subtle)]/70",
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {!notif.isRead && (
                        <span
                          className={cn(
                            "h-2 w-2 shrink-0 rounded-full",
                            notif.severity === "critical"
                              ? "bg-[var(--money-out-accent)]"
                              : notif.severity === "warning"
                                ? "bg-[var(--pending-accent)]"
                                : "bg-[var(--money-in-accent)]",
                          )}
                        />
                      )}
                      <span className="truncate text-xs font-semibold text-[var(--foreground)]">
                        {notif.title}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-[var(--muted-foreground)]">
                      {notif.body ?? notif.workspaceName}
                    </div>
                  </div>
                  <Badge variant="neutral" className="shrink-0 text-[10px]">
                    {NOTIFICATION_CATEGORY_LABELS[notif.category]}
                  </Badge>
                </Link>
              ))
            )}
          </CardContent>
        </Card>

        <Card className="flex flex-col">
          <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
            <div className="flex items-center gap-2">
              <AlarmClock className="h-4 w-4 text-[#79591C]" />
              <div>
                <CardTitle className="flex items-center gap-2">
                  <span>Upcoming Reminders</span>
                  {summary.overdueItemsCount > 0 && (
                    <Badge variant="warning" className="h-4 px-1.5 text-[10px]">
                      {summary.overdueItemsCount} overdue
                    </Badge>
                  )}
                </CardTitle>
                <CardDescription>
                  Scheduled reminders & quick actions
                </CardDescription>
              </div>
            </div>
            <Link
              href="/notifications?tab=reminders&new=1"
              className={cn(
                buttonVariants({ variant: "outline", size: "sm" }),
                "text-xs h-8",
              )}
            >
              <Plus className="h-3 w-3" />
              Reminder
            </Link>
          </CardHeader>
          <CardContent className="pt-3 space-y-2">
            {summary.notificationsSchemaPending ? (
              <div className="rounded-xl border border-[var(--pending-border)] bg-[var(--pending-bg)] p-3 text-xs text-[var(--pending-text)]">
                Reminders module awaits migration 012.
              </div>
            ) : summary.upcomingReminders.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--muted-foreground)]">
                No pending reminders scheduled.
              </div>
            ) : (
              summary.upcomingReminders.slice(0, 4).map((rem) => (
                <div
                  key={rem.id}
                  className="flex items-center justify-between gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/55 p-2.5"
                >
                  <Link
                    href="/notifications?tab=reminders"
                    className="min-w-0 flex-1"
                  >
                    <div className="truncate text-xs font-semibold text-[var(--foreground)]">
                      {rem.title}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-[var(--muted-foreground)]">
                      {formatReminderIstSchedule(rem.dueDate, rem.dueTime)} ·{" "}
                      {rem.workspaceName}
                    </div>
                  </Link>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      disabled={busyReminderId === rem.id}
                      onClick={() =>
                        void handleQuickReminderStatus(
                          rem.id,
                          rem.workspaceId,
                          "completed",
                        )
                      }
                      aria-label="Complete reminder"
                      title="Mark completed"
                      className="h-7 w-7 text-[var(--money-in-text)]"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      disabled={busyReminderId === rem.id}
                      onClick={() =>
                        void handleQuickReminderStatus(
                          rem.id,
                          rem.workspaceId,
                          "dismissed",
                        )
                      }
                      aria-label="Dismiss reminder"
                      title="Dismiss reminder"
                      className="h-7 w-7 text-[var(--muted-foreground)]"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </section>

      {/* Pending Approvals Snapshot */}
      {((summary.pendingApprovalsCount ?? 0) > 0 ||
        summary.approvalsSchemaPending) && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[#255469]" />
              <div>
                <CardTitle className="flex items-center gap-2">
                  <span>Pending Approvals</span>
                  {(summary.pendingApprovalsForMeCount ?? 0) > 0 && (
                    <Badge variant="warning" className="h-4 px-1.5 text-[10px]">
                      {summary.pendingApprovalsForMeCount} awaiting your review
                    </Badge>
                  )}
                </CardTitle>
                <CardDescription>
                  Maker-checker authorizations ({summary.pendingApprovalsCount ?? 0} total pending in scope)
                </CardDescription>
              </div>
            </div>
            <Link
              href="/approvals"
              className={cn(
                buttonVariants({ variant: "ghost", size: "sm" }),
                "text-xs",
              )}
            >
              Open Approvals
            </Link>
          </CardHeader>
          <CardContent className="pt-3">
            {summary.approvalsSchemaPending ? (
              <div className="rounded-xl border border-[var(--pending-border)] bg-[var(--pending-bg)] p-3 text-xs text-[var(--pending-text)]">
                Approval workflow tables await migration 015. Existing operations remain active.
              </div>
            ) : (summary.pendingApprovalsForMe?.length ?? 0) === 0 ? (
              <div className="flex items-center justify-between gap-2 text-xs text-[var(--muted-foreground)]">
                <span>
                  {summary.pendingApprovalsCount ?? 0} pending request(s) in queue — none eligible for your decision right now.
                </span>
                <Link
                  href="/approvals"
                  className="font-semibold text-[var(--foreground)] underline underline-offset-2"
                >
                  View Queue
                </Link>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {(summary.pendingApprovalsForMe ?? []).map((req) => (
                  <Link
                    key={req.id}
                    href={`/approvals/${req.id}`}
                    className="flex items-center justify-between gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/55 p-2.5 transition-colors hover:bg-[var(--surface-subtle)]"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-[var(--foreground)]">
                        {req.requestNumber} · {req.summary}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-[var(--muted-foreground)]">
                        {req.requesterName} · {req.workspaceName}
                      </div>
                    </div>
                    {req.amount !== null && (
                      <span className="shrink-0 text-xs font-bold tabular-nums text-[var(--foreground)]">
                        {formatCurrency(req.amount)}
                      </span>
                    )}
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Active Budgets Snapshot */}
      {((summary.activeBudgets && summary.activeBudgets.length > 0) ||
        summary.budgetsSchemaPending) && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
            <div className="flex items-center gap-2">
              <Wallet className="h-4 w-4 text-[#79591C]" />
              <div>
                <CardTitle className="flex items-center gap-2">
                  <span>Active Budgets</span>
                  {(summary.budgetPortfolio?.overBudgetCount ?? 0) > 0 && (
                    <Badge variant="negative" className="h-4 px-1.5 text-[10px]">
                      {summary.budgetPortfolio?.overBudgetCount} over limit
                    </Badge>
                  )}
                </CardTitle>
                <CardDescription>
                  Expense limits & income targets ({activeWorkspace.name})
                </CardDescription>
              </div>
            </div>
            <Link
              href="/budgets"
              className={cn(
                buttonVariants({ variant: "ghost", size: "sm" }),
                "text-xs",
              )}
            >
              Open Budgets
            </Link>
          </CardHeader>
          <CardContent className="pt-3">
            {summary.budgetsSchemaPending ? (
              <div className="rounded-xl border border-[var(--pending-border)] bg-[var(--pending-bg)] p-3 text-xs text-[var(--pending-text)]">
                Budgets module awaits migration 014. Existing ledger panels remain active.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                {(summary.activeBudgets ?? []).slice(0, 3).map((b) => (
                  <Link
                    key={b.id}
                    href={`/budgets/${b.id}`}
                    className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/55 p-3 space-y-2 hover:bg-[var(--surface-subtle)] transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate font-semibold text-[var(--foreground)]">
                        {b.name}
                      </span>
                      <span className="shrink-0 font-semibold tabular-nums">
                        {b.percentUsed}%
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface)] border border-[var(--border)]">
                      <div
                        className={cn(
                          "h-full",
                          b.budgetKind === "income_target" || b.healthTone === "normal"
                            ? "bg-[var(--money-in-accent)]"
                            : b.healthTone === "warning"
                              ? "bg-[var(--pending-accent)]"
                              : "bg-[var(--money-out-accent)]",
                        )}
                        style={{ width: `${Math.min(100, b.percentUsed)}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-[var(--muted-foreground)] tabular-nums">
                      <span>
                        {formatCurrency(b.actualAmount)} / {formatCurrency(b.amount)}
                      </span>
                      <span>{b.workspaceName}</span>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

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

export function DashboardCachedFallback() {
  const cached = useCachedModuleSnapshot<DashboardSummaryData>(
    "dashboard",
    "overview",
  );
  if (!cached) {
    return (
      <InlineRoutePendingState
        title="Overview"
        description="Loading activity, alerts, and tasks..."
      />
    );
  }
  return (
    <>
      <BackgroundSyncBanner />
      <OverviewDashboard
        summary={cached.data}
        schemaPending={cached.schemaPending}
      />
    </>
  );
}
