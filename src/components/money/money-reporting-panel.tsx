"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Building2,
  Clock,
  Loader2,
  Receipt,
  Scale,
  User,
} from "lucide-react";
import { MetricCard } from "@/components/dashboard/metric-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { formatCompactCurrency, formatCurrency } from "@/lib/format";
import { isSettledPaymentStatus } from "@/lib/finance/financial-rules";
import {
  getObligationStatusBadgeVariant,
  getTransactionStatusBadgeVariant,
  SELECT_CONTROL_CLASS,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import type {
  DateRangePreset,
  MoneyReportingSummary,
  ObligationRecord,
  TransactionRecord,
  Workspace,
} from "@/types/workspace";

const CashFlowChart = dynamic(
  () =>
    import("@/components/dashboard/cash-flow-chart").then(
      (mod) => mod.CashFlowChart,
    ),
  {
    loading: () => (
      <Card className="p-6">
        <div className="flex items-center gap-2 text-xs text-[var(--muted-foreground)]">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading cash flow chart...
        </div>
      </Card>
    ),
  },
);

const PERIOD_OPTIONS: { id: DateRangePreset; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "week", label: "This Week" },
  { id: "month", label: "This Month" },
  { id: "last_month", label: "Last Month" },
  { id: "year", label: "This Year" },
  { id: "custom", label: "Custom" },
];

function deltaLabel(current: number, previous: number, periodLabel: string) {
  if (previous === 0) {
    return `${periodLabel} · ${current === 0 ? "No prior entries" : "New activity"}`;
  }
  const pct = Math.round(((current - previous) / previous) * 100);
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct}% vs prior period`;
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(d);
}

export function MoneyReportingPanel({
  initialReporting,
  workspaces,
  transactions,
  obligations,
  onNavigateTab,
}: {
  initialReporting: MoneyReportingSummary;
  workspaces: Workspace[];
  transactions: TransactionRecord[];
  obligations: ObligationRecord[];
  onNavigateTab?: (
    tab:
      | "transactions"
      | "money_in"
      | "money_out"
      | "receivables"
      | "payables",
  ) => void;
}) {
  const [reporting, setReporting] =
    React.useState<MoneyReportingSummary>(initialReporting);
  const [preset, setPreset] = React.useState<DateRangePreset>(
    initialReporting.preset ?? "month",
  );
  const [sourceFilter, setSourceFilter] = React.useState<string>("all");
  const [trendRange, setTrendRange] = React.useState<"6m" | "12m">("6m");
  const [customFrom, setCustomFrom] = React.useState("");
  const [customTo, setCustomTo] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const reportCacheRef = React.useRef<Map<string, MoneyReportingSummary>>(
    new Map([[`${initialReporting.preset ?? "month"}|all||`, initialReporting]]),
  );

  const personalWorkspaces = React.useMemo(
    () =>
      workspaces.filter(
        (w) => w.kind === "personal" && w.status !== "suspended",
      ),
    [workspaces],
  );
  const companyWorkspaces = React.useMemo(
    () =>
      workspaces.filter(
        (w) => w.kind === "company" && w.status !== "suspended",
      ),
    [workspaces],
  );

  const activeSourceLabel = React.useMemo(() => {
    if (sourceFilter === "all") return "All Sources";
    const matched = workspaces.find((w) => w.id === sourceFilter);
    return matched
      ? matched.kind === "personal"
        ? "General"
        : matched.name
      : "All Sources";
  }, [sourceFilter, workspaces]);

  const fetchReport = React.useCallback(
    async (
      nextPreset: DateRangePreset,
      nextSource: string,
      nextFrom = "",
      nextTo = "",
    ) => {
      const cacheKey = `${nextPreset}|${nextSource}|${nextPreset === "custom" ? nextFrom : ""}|${nextPreset === "custom" ? nextTo : ""}`;
      const cached = reportCacheRef.current.get(cacheKey);
      if (cached) {
        setReporting(cached);
        setError(null);
        return;
      }

      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          period: nextPreset,
          ws: nextSource,
        });
        if (nextPreset === "custom" && nextFrom && nextTo) {
          params.set("from", nextFrom);
          params.set("to", nextTo);
        }
        const res = await fetch(`/api/money/reporting?${params.toString()}`, {
          cache: "no-store",
        });
        if (!res.ok) {
          const json = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          setError(json?.error ?? "Unable to refresh reporting.");
          return;
        }
        const json = (await res.json()) as MoneyReportingSummary;
        reportCacheRef.current.set(cacheKey, json);
        setReporting(json);
      } catch {
        setError("Unable to refresh reporting right now.");
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  function handlePresetChange(nextPreset: DateRangePreset) {
    setPreset(nextPreset);
    if (nextPreset === "custom") {
      if (customFrom && customTo) {
        void fetchReport("custom", sourceFilter, customFrom, customTo);
      }
      return;
    }
    void fetchReport(nextPreset, sourceFilter);
  }

  function handleSourceChange(nextSource: string) {
    setSourceFilter(nextSource);
    void fetchReport(preset, nextSource, customFrom, customTo);
  }

  function handleCustomSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!customFrom || !customTo) return;
    void fetchReport("custom", sourceFilter, customFrom, customTo);
  }

  const scopedRecentTransactions = React.useMemo(() => {
    const list =
      sourceFilter === "all"
        ? transactions
        : transactions.filter((t) => t.workspaceId === sourceFilter);
    return list.slice(0, 8);
  }, [transactions, sourceFilter]);

  const pendingItems = React.useMemo(() => {
    const pendingTx = transactions
      .filter(
        (t) =>
          !isSettledPaymentStatus(t.status) &&
          t.status !== "cancelled" &&
          (sourceFilter === "all" || t.workspaceId === sourceFilter),
      )
      .slice(0, 3)
      .map((t) => ({
        id: `tx-${t.id}`,
        href: `/money/${t.id}`,
        direction: t.direction,
        title: t.personName ?? t.purpose,
        subtitle: `${t.workspaceName} · ${t.purpose}`,
        statusLabel: t.status.replace("_", " "),
        badgeVariant: getTransactionStatusBadgeVariant(t.status),
        amount: t.amount,
      }));

    const openObs = obligations
      .filter(
        (o) =>
          (o.status === "open" || o.status === "partial") &&
          (sourceFilter === "all" || o.workspaceId === sourceFilter),
      )
      .slice(0, Math.max(0, 5 - pendingTx.length))
      .map((o) => ({
        id: `ob-${o.id}`,
        href:
          o.direction === "receivable"
            ? "/money?tab=receivables"
            : "/money?tab=payables",
        direction: o.direction === "receivable" ? ("in" as const) : ("out" as const),
        title: o.title,
        subtitle: `${o.workspaceName}${o.personName ? ` · ${o.personName}` : ""}`,
        statusLabel: o.status,
        badgeVariant: getObligationStatusBadgeVariant(o.status),
        amount: o.remainingAmount,
      }));

    return [...pendingTx, ...openObs];
  }, [transactions, obligations, sourceFilter]);

  const maxSourceVolume = React.useMemo(
    () =>
      Math.max(
        1,
        ...reporting.sourceBreakdown.map((s) => s.received + s.paid),
      ),
    [reporting.sourceBreakdown],
  );
  const maxMethodVolume = React.useMemo(
    () =>
      Math.max(
        1,
        ...reporting.methodBreakdown.map((m) => m.received + m.paid),
      ),
    [reporting.methodBreakdown],
  );

  return (
    <div className="space-y-4">
      {/* Compact Reporting Controls Bar */}
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex w-full lg:w-auto items-center gap-1 overflow-x-auto rounded-[10px] border border-[var(--border)] bg-[var(--surface)] p-0.5">
          {PERIOD_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => handlePresetChange(opt.id)}
              className={cn(
                "shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
                preset === opt.id
                  ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                  : "text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)] hover:text-[var(--foreground)]",
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {preset === "custom" && (
            <form
              onSubmit={handleCustomSubmit}
              className="flex flex-wrap items-center gap-1.5"
            >
              <Input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="h-8 w-auto text-xs"
                aria-label="Report from date"
              />
              <span className="text-xs text-[var(--muted-foreground)]">to</span>
              <Input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="h-8 w-auto text-xs"
                aria-label="Report to date"
              />
              <Button type="submit" size="sm" variant="secondary">
                Apply
              </Button>
            </form>
          )}

          <div className="w-[180px]">
            <select
              value={sourceFilter}
              onChange={(e) => handleSourceChange(e.target.value)}
              className={SELECT_CONTROL_CLASS}
              aria-label="Filter report by source"
            >
              <option value="all">All Sources</option>
              {personalWorkspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  General
                </option>
              ))}
              {companyWorkspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </div>

          {loading && (
            <span className="inline-flex items-center gap-1 text-xs text-[var(--muted-foreground)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Updating...
            </span>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3.5 py-2 text-xs text-[var(--money-out-text)]">
          {error}
        </div>
      )}

      {/* 5 Financial Reporting KPI Cards */}
      <section
        aria-label="Financial KPI summary"
        className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-5"
      >
        <button
          type="button"
          onClick={() => onNavigateTab?.("money_in")}
          className="text-left cursor-pointer"
        >
          <MetricCard
            label={`Money Received (${reporting.periodLabel})`}
            amount={reporting.receivedInPeriod}
            sublabel={deltaLabel(
              reporting.receivedInPeriod,
              reporting.prevReceivedInPeriod,
              reporting.periodLabel,
            )}
            tone="positive"
            icon={<ArrowDownLeft className="h-3.5 w-3.5 sm:h-4 sm:w-4" />}
            className="h-full"
          />
        </button>

        <button
          type="button"
          onClick={() => onNavigateTab?.("money_out")}
          className="text-left cursor-pointer"
        >
          <MetricCard
            label={`Money Paid (${reporting.periodLabel})`}
            amount={reporting.paidInPeriod}
            sublabel={deltaLabel(
              reporting.paidInPeriod,
              reporting.prevPaidInPeriod,
              reporting.periodLabel,
            )}
            tone="negative"
            icon={<ArrowUpRight className="h-3.5 w-3.5 sm:h-4 sm:w-4" />}
            className="h-full"
          />
        </button>

        <div className="col-span-2 lg:col-span-1">
          <MetricCard
            label={`Net Cash Flow (${reporting.periodLabel})`}
            amount={reporting.netCashFlow}
            sublabel="Actual received minus paid"
            tone="neutral"
            icon={<Scale className="h-3.5 w-3.5 sm:h-4 sm:w-4" />}
            className="h-full"
          />
        </div>

        <button
          type="button"
          onClick={() => onNavigateTab?.("receivables")}
          className="text-left cursor-pointer"
        >
          <MetricCard
            label="Receivables"
            amount={reporting.totalReceivables}
            sublabel={`${reporting.receivablesCount} open ${
              reporting.receivablesCount === 1 ? "item" : "items"
            } to collect`}
            tone="yellow"
            icon={<Receipt className="h-3.5 w-3.5 sm:h-4 sm:w-4" />}
            className="h-full"
          />
        </button>

        <button
          type="button"
          onClick={() => onNavigateTab?.("payables")}
          className="text-left cursor-pointer"
        >
          <MetricCard
            label="Payables"
            amount={reporting.totalPayables}
            sublabel={`${reporting.payablesCount} pending ${
              reporting.payablesCount === 1 ? "due" : "dues"
            }`}
            tone="lavender"
            icon={<Clock className="h-3.5 w-3.5 sm:h-4 sm:w-4" />}
            className="h-full"
          />
        </button>
      </section>

      {/* Main 2-Column Analytics Section: Cash Flow Trend (~67%) + Pending Panel (~33%) */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-12 items-stretch">
        <div className="lg:col-span-8">
          <CashFlowChart
            data={reporting.monthlyCashFlow}
            workspaceName={activeSourceLabel}
            periodLabel={reporting.periodLabel}
            trendRange={trendRange}
            onTrendRangeChange={setTrendRange}
          />
        </div>

        <Card className="lg:col-span-4 flex flex-col border-[var(--border)] bg-[var(--surface)] shadow-2xs">
          <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm font-semibold">
                Pending &amp; Open
              </CardTitle>
              <Badge variant="yellow" className="h-5 px-1.5 text-[10px]">
                {reporting.pendingCount +
                  reporting.receivablesCount +
                  reporting.payablesCount}
              </Badge>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab?.("transactions")}
              className="text-xs font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
            >
              View all
            </button>
          </CardHeader>

          <CardContent className="flex flex-1 flex-col justify-between pt-3 space-y-3">
            <div className="divide-y divide-[var(--border)]">
              {pendingItems.length === 0 ? (
                <div className="py-8 text-center text-xs text-[var(--muted-foreground)]">
                  No pending payments or open obligations in {activeSourceLabel}.
                </div>
              ) : (
                pendingItems.map((item) => (
                  <Link
                    key={item.id}
                    href={item.href}
                    className="flex items-start justify-between gap-2.5 py-2.5 first:pt-1 last:pb-1 rounded-lg px-1.5 -mx-1.5 transition-colors hover:bg-[var(--surface-subtle)]"
                  >
                    <div className="flex min-w-0 items-start gap-2.5">
                      <span
                        className={cn(
                          "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg",
                          item.direction === "in"
                            ? "bg-[var(--money-in-bg)] text-[var(--money-in-text)]"
                            : "bg-[var(--money-out-bg)] text-[var(--money-out-text)]",
                        )}
                      >
                        {item.direction === "in" ? (
                          <ArrowDownLeft className="h-3.5 w-3.5" />
                        ) : (
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-[var(--foreground)]">
                          {item.title}
                        </div>
                        <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                          {item.subtitle}
                        </div>
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-xs font-semibold tabular-nums text-[var(--foreground)]">
                        {formatCurrency(item.amount)}
                      </div>
                      <Badge
                        variant={item.badgeVariant}
                        className="mt-0.5 h-4 px-1.5 text-[9px]"
                      >
                        {item.statusLabel}
                      </Badge>
                    </div>
                  </Link>
                ))
              )}
            </div>

            <div className="rounded-xl border border-[var(--pending-border)] bg-[var(--pending-bg)]/70 px-3 py-2 text-[11px] text-[var(--pending-text)] tabular-nums">
              <div className="flex items-center justify-between">
                <span>Pending In ({reporting.periodLabel})</span>
                <strong className="font-semibold text-[var(--money-in-text)]">
                  {formatCurrency(reporting.pendingInPeriod)}
                </strong>
              </div>
              <div className="mt-0.5 flex items-center justify-between">
                <span>Pending Out ({reporting.periodLabel})</span>
                <strong className="font-semibold text-[var(--money-out-text)]">
                  {formatCurrency(reporting.pendingOutPeriod)}
                </strong>
              </div>
            </div>
          </CardContent>
        </Card>
      </section>

      {/* Recent Transactions Table (Inside Money -> Overview only) */}
      <Card className="border-[var(--border)] bg-[var(--surface)] shadow-2xs overflow-hidden">
        <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
          <div>
            <CardTitle className="text-sm font-semibold">
              Recent Transactions
            </CardTitle>
            <CardDescription className="text-xs">
              Latest activity · {activeSourceLabel}
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onNavigateTab?.("transactions")}
            className="text-xs"
          >
            View all
          </Button>
        </CardHeader>

        {scopedRecentTransactions.length === 0 ? (
          <CardContent className="py-8 text-center text-xs text-[var(--muted-foreground)]">
            No transactions recorded for {activeSourceLabel} yet.
          </CardContent>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)] text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                  <tr>
                    <th className="px-4 py-2.5">Type</th>
                    <th className="px-4 py-2.5">Counterparty / Description</th>
                    <th className="px-4 py-2.5">Source</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Amount</th>
                    <th className="px-4 py-2.5 text-right">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {scopedRecentTransactions.map((tx) => (
                    <tr
                      key={tx.id}
                      className="transition-colors hover:bg-[var(--surface-subtle)]/70"
                    >
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span
                          className={cn(
                            "inline-flex items-center gap-1 text-xs font-medium",
                            tx.direction === "in"
                              ? "text-[var(--money-in-text)]"
                              : "text-[var(--money-out-text)]",
                          )}
                        >
                          {tx.direction === "in" ? (
                            <ArrowDownLeft className="h-3.5 w-3.5" />
                          ) : (
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          )}
                          {tx.direction === "in" ? "Money In" : "Money Out"}
                        </span>
                      </td>
                      <td className="px-4 py-2.5">
                        <Link
                          href={`/money/${tx.id}`}
                          className="font-semibold text-[var(--foreground)] hover:underline"
                        >
                          {tx.personName ?? tx.purpose}
                        </Link>
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          {tx.purpose} · {tx.category}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-[var(--muted-foreground)]">
                        {tx.workspaceName}
                      </td>
                      <td className="px-4 py-2.5">
                        <Badge
                          variant={getTransactionStatusBadgeVariant(tx.status)}
                        >
                          {tx.status.replace("_", " ")}
                        </Badge>
                      </td>
                      <td
                        className={cn(
                          "px-4 py-2.5 text-right font-semibold tabular-nums whitespace-nowrap",
                          tx.status === "cancelled"
                            ? "text-[var(--cancelled-text)] line-through"
                            : tx.direction === "in"
                              ? "text-[var(--money-in-text)]"
                              : "text-[var(--money-out-text)]",
                        )}
                      >
                        {tx.direction === "in" ? "+" : "-"}
                        {formatCurrency(tx.amount)}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap text-[var(--muted-foreground)] tabular-nums">
                        {formatShortDate(tx.transactionDate)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Card List */}
            <div className="divide-y divide-[var(--border)] md:hidden">
              {scopedRecentTransactions.map((tx) => (
                <Link
                  key={tx.id}
                  href={`/money/${tx.id}`}
                  className="flex items-start justify-between gap-3 px-4 py-3 transition-colors hover:bg-[var(--surface-subtle)]"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold text-[var(--foreground)]">
                      {tx.personName ?? tx.purpose}
                    </div>
                    <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                      {tx.purpose} · {tx.workspaceName}
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-[10px] text-[var(--muted-foreground)]">
                      <span>{formatShortDate(tx.transactionDate)}</span>
                      <Badge
                        variant={getTransactionStatusBadgeVariant(tx.status)}
                        className="h-4 px-1.5 text-[9px]"
                      >
                        {tx.status.replace("_", " ")}
                      </Badge>
                    </div>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 text-xs font-semibold tabular-nums",
                      tx.direction === "in"
                        ? "text-[var(--money-in-text)]"
                        : "text-[var(--money-out-text)]",
                    )}
                  >
                    {tx.direction === "in" ? "+" : "-"}
                    {formatCurrency(tx.amount)}
                  </span>
                </Link>
              ))}
            </div>
          </>
        )}
      </Card>

      {/* Reporting Breakdowns: By Source & By Payment Method */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="border-[var(--border)] bg-[var(--surface)] shadow-2xs">
          <CardHeader className="border-b border-[var(--border)] pb-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <CardTitle className="text-sm font-semibold">
                  Breakdown by Source
                </CardTitle>
                <CardDescription className="text-xs">
                  General &amp; authorized companies · {reporting.periodLabel}
                </CardDescription>
              </div>
              {sourceFilter !== "all" && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => handleSourceChange("all")}
                  className="text-xs"
                >
                  Show All Sources
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent className="pt-3 divide-y divide-[var(--border)] text-xs">
            {reporting.sourceBreakdown.length === 0 ? (
              <p className="py-6 text-center text-[var(--muted-foreground)]">
                No settled activity in this period.
              </p>
            ) : (
              reporting.sourceBreakdown.map((item) => {
                const totalVol = item.received + item.paid;
                const widthPct =
                  totalVol > 0
                    ? Math.max(4, Math.round((totalVol / maxSourceVolume) * 100))
                    : 0;
                const inSharePct =
                  totalVol > 0
                    ? Math.round((item.received / totalVol) * 100)
                    : 0;

                return (
                  <button
                    key={item.workspaceId}
                    type="button"
                    onClick={() => handleSourceChange(item.workspaceId)}
                    className={cn(
                      "w-full space-y-1.5 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer",
                      sourceFilter === item.workspaceId &&
                        "bg-[var(--surface-subtle)]",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2 font-semibold text-[var(--foreground)]">
                        {item.workspaceKind === "personal" ? (
                          <User className="h-3.5 w-3.5 shrink-0 text-[var(--net-accent)]" />
                        ) : (
                          <Building2 className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
                        )}
                        <span className="truncate">{item.workspaceName}</span>
                        <span className="text-[10px] font-normal text-[var(--muted-foreground)]">
                          ({item.count})
                        </span>
                      </span>
                      <span
                        className={cn(
                          "shrink-0 font-semibold tabular-nums",
                          item.net >= 0
                            ? "text-[var(--money-in-text)]"
                            : "text-[var(--money-out-text)]",
                        )}
                      >
                        {item.net >= 0 ? "+" : ""}
                        {formatCurrency(item.net)}
                      </span>
                    </div>

                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]">
                      {widthPct > 0 && (
                        <div
                          className="flex h-full overflow-hidden rounded-full"
                          style={{ width: `${widthPct}%` }}
                        >
                          {inSharePct > 0 && (
                            <div
                              className="h-full bg-[var(--money-in-accent)]"
                              style={{ width: `${inSharePct}%` }}
                            />
                          )}
                          {100 - inSharePct > 0 && (
                            <div
                              className="h-full bg-[var(--money-out-accent)]"
                              style={{ width: `${100 - inSharePct}%` }}
                            />
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-[var(--muted-foreground)] tabular-nums">
                      <span>In {formatCompactCurrency(item.received)}</span>
                      <span>Out {formatCompactCurrency(item.paid)}</span>
                    </div>
                  </button>
                );
              })
            )}
          </CardContent>
        </Card>

        <Card className="border-[var(--border)] bg-[var(--surface)] shadow-2xs">
          <CardHeader className="border-b border-[var(--border)] pb-3">
            <CardTitle className="text-sm font-semibold">
              Breakdown by Payment Method
            </CardTitle>
            <CardDescription className="text-xs">
              Settled inflows &amp; outflows · {reporting.periodLabel}
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-3 divide-y divide-[var(--border)] text-xs">
            {reporting.methodBreakdown.length === 0 ? (
              <p className="py-6 text-center text-[var(--muted-foreground)]">
                No settled payment method activity in this period.
              </p>
            ) : (
              reporting.methodBreakdown.map((item) => {
                const totalVol = item.received + item.paid;
                const widthPct =
                  totalVol > 0
                    ? Math.max(4, Math.round((totalVol / maxMethodVolume) * 100))
                    : 0;
                const inSharePct =
                  totalVol > 0
                    ? Math.round((item.received / totalVol) * 100)
                    : 0;

                return (
                  <div key={item.method} className="space-y-1.5 px-2 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold uppercase text-[var(--foreground)]">
                        {item.method.replace("_", " ")}
                        <span className="ml-1.5 text-[10px] font-normal lowercase text-[var(--muted-foreground)]">
                          ({item.count})
                        </span>
                      </span>
                      <span
                        className={cn(
                          "shrink-0 font-semibold tabular-nums",
                          item.net >= 0
                            ? "text-[var(--money-in-text)]"
                            : "text-[var(--money-out-text)]",
                        )}
                      >
                        {item.net >= 0 ? "+" : ""}
                        {formatCurrency(item.net)}
                      </span>
                    </div>

                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]">
                      {widthPct > 0 && (
                        <div
                          className="flex h-full overflow-hidden rounded-full"
                          style={{ width: `${widthPct}%` }}
                        >
                          {inSharePct > 0 && (
                            <div
                              className="h-full bg-[var(--money-in-accent)]"
                              style={{ width: `${inSharePct}%` }}
                            />
                          )}
                          {100 - inSharePct > 0 && (
                            <div
                              className="h-full bg-[var(--money-out-accent)]"
                              style={{ width: `${100 - inSharePct}%` }}
                            />
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-[var(--muted-foreground)] tabular-nums">
                      <span>In {formatCompactCurrency(item.received)}</span>
                      <span>Out {formatCompactCurrency(item.paid)}</span>
                    </div>
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
