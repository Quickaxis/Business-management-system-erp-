"use client";

import * as React from "react";
import Link from "next/link";
import { Building2, ArrowDownLeft, ArrowUpRight, Loader2, Scale, User } from "lucide-react";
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
import { SelectPopover, type SelectPopoverOption } from "@/components/ui/select-popover";
import {
  hasGeneratedReceipt,
  subscribeReceiptGenerated,
  subscribeTransactionRecorded,
} from "@/lib/finance/receipt-status";
import { resolveTransactionDisplay } from "@/lib/finance/transaction-display";
import { formatCompactCurrency, formatCurrency } from "@/lib/format";
import { getTransactionStatusBadgeVariant } from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import type {
  DateRangePreset,
  MoneyReportingSummary,
  ObligationRecord,
  TransactionRecord,
  Workspace,
} from "@/types/workspace";

function buildRecentMonthOptions(): SelectPopoverOption[] {
  const opts: SelectPopoverOption[] = [
    { value: "preset:month", label: "This Month", group: "Quick Periods" },
    { value: "preset:last_month", label: "Last Month", group: "Quick Periods" },
    { value: "preset:today", label: "Today", group: "Quick Periods" },
    { value: "preset:week", label: "This Week", group: "Quick Periods" },
    { value: "preset:year", label: "This Year", group: "Quick Periods" },
    { value: "preset:custom", label: "Custom Range...", group: "Quick Periods" },
  ];
  const now = new Date();
  for (let i = 0; i < 12; i += 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const label = new Intl.DateTimeFormat("en-IN", {
      month: "long",
      year: "numeric",
    }).format(d);
    opts.push({
      value: `month:${yyyy}-${mm}`,
      label,
      group: "Select Month",
    });
  }
  return opts;
}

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
  onNavigateTab,
}: {
  initialReporting: MoneyReportingSummary;
  workspaces: Workspace[];
  transactions: TransactionRecord[];
  obligations?: ObligationRecord[];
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
  const [selectedPeriodValue, setSelectedPeriodValue] = React.useState<string>(
    `preset:${initialReporting.preset ?? "month"}`,
  );
  const [visiblePaymentsCount, setVisiblePaymentsCount] = React.useState(20);
  const [customFrom, setCustomFrom] = React.useState("");
  const [customTo, setCustomTo] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [receiptRevision, setReceiptRevision] = React.useState(0);
  const [liveNewTxs, setLiveNewTxs] = React.useState<TransactionRecord[]>([]);

  React.useEffect(() => {
    const unsubReceipt = subscribeReceiptGenerated(() =>
      setReceiptRevision((r) => r + 1),
    );
    const unsubTx = subscribeTransactionRecorded((tx) => {
      setLiveNewTxs((prev) =>
        prev.some((p) => p.id === tx.id) ? prev : [tx, ...prev],
      );
    });
    return () => {
      unsubReceipt();
      unsubTx();
    };
  }, []);

  const liveReporting = React.useMemo(() => {
    let extraIn = 0;
    let extraOut = 0;
    for (const tx of liveNewTxs) {
      if (sourceFilter !== "all" && tx.workspaceId !== sourceFilter) continue;
      if (tx.status === "pending" || tx.status === "cancelled") continue;
      if (tx.direction === "in") extraIn += tx.amount;
      else extraOut += tx.amount;
    }
    if (extraIn === 0 && extraOut === 0) return reporting;
    const receivedInPeriod = reporting.receivedInPeriod + extraIn;
    const paidInPeriod = reporting.paidInPeriod + extraOut;
    return {
      ...reporting,
      receivedInPeriod,
      paidInPeriod,
      netCashFlow: receivedInPeriod - paidInPeriod,
    };
  }, [reporting, liveNewTxs, sourceFilter]);

  const periodOptions = React.useMemo(() => buildRecentMonthOptions(), []);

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

  const sourceOptions = React.useMemo<SelectPopoverOption[]>(() => {
    const opts: SelectPopoverOption[] = [
      { value: "all", label: "All Sources", description: "General & all companies" },
    ];
    for (const w of personalWorkspaces) {
      opts.push({
        value: w.id,
        label: w.name || "General (Personal)",
        group: "Personal",
      });
    }
    for (const w of companyWorkspaces) {
      opts.push({
        value: w.id,
        label: w.name,
        group: "Companies",
      });
    }
    return opts;
  }, [personalWorkspaces, companyWorkspaces]);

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

  function handlePeriodSelect(nextVal: string) {
    setSelectedPeriodValue(nextVal);
    setVisiblePaymentsCount(20);
    if (nextVal.startsWith("month:")) {
      const ym = nextVal.slice("month:".length);
      const [yStr, mStr] = ym.split("-");
      const y = Number(yStr);
      const m = Number(mStr);
      if (Number.isFinite(y) && Number.isFinite(m) && m >= 1 && m <= 12) {
        const lastDay = new Date(y, m, 0).getDate();
        const from = `${ym}-01`;
        const to = `${ym}-${String(lastDay).padStart(2, "0")}`;
        setPreset("custom");
        setCustomFrom(from);
        setCustomTo(to);
        void fetchReport("custom", sourceFilter, from, to);
        return;
      }
    }
    const nextPreset = (nextVal.replace(/^preset:/, "") || "month") as DateRangePreset;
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
    setVisiblePaymentsCount(20);
    void fetchReport(preset, nextSource, customFrom, customTo);
  }

  function handleCustomSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!customFrom || !customTo) return;
    void fetchReport("custom", sourceFilter, customFrom, customTo);
  }

  const allScopedTransactions = React.useMemo(() => {
    const bySource =
      sourceFilter === "all"
        ? transactions
        : transactions.filter((t) => t.workspaceId === sourceFilter);

    if (selectedPeriodValue.startsWith("month:")) {
      const ym = selectedPeriodValue.slice("month:".length);
      return bySource.filter((t) => t.transactionDate.startsWith(ym));
    }
    if (preset === "custom" && customFrom && customTo) {
      return bySource.filter((t) => {
        const day = t.transactionDate.slice(0, 10);
        return day >= customFrom && day <= customTo;
      });
    }
    return bySource;
  }, [transactions, sourceFilter, selectedPeriodValue, preset, customFrom, customTo]);

  const scopedRecentTransactions = React.useMemo(() => {
    return allScopedTransactions.slice(0, visiblePaymentsCount);
  }, [allScopedTransactions, visiblePaymentsCount]);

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
      {/* Clean Reporting Controls Bar (Custom BizFlow Popovers) */}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
          <div className="sm:w-[190px]">
            <SelectPopover
              value={selectedPeriodValue}
              onValueChange={handlePeriodSelect}
              options={periodOptions}
              placeholder="Select Month"
              ariaLabel="Filter report by month or period"
            />
          </div>

          <div className="sm:w-[200px]">
            <SelectPopover
              value={sourceFilter}
              onValueChange={handleSourceChange}
              options={sourceOptions}
              placeholder="All Sources"
              ariaLabel="Filter report by source"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedPeriodValue === "preset:custom" && (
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

      {/* 3 Core Cash Flow KPI Cards */}
      <section
        aria-label="Financial KPI summary"
        className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3"
      >
        <button
          type="button"
          onClick={() => onNavigateTab?.("money_in")}
          className="text-left cursor-pointer"
        >
          <MetricCard
            label={`Money Received (${liveReporting.periodLabel})`}
            amount={liveReporting.receivedInPeriod}
            sublabel={deltaLabel(
              liveReporting.receivedInPeriod,
              liveReporting.prevReceivedInPeriod,
              liveReporting.periodLabel,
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
            label={`Money Paid (${liveReporting.periodLabel})`}
            amount={liveReporting.paidInPeriod}
            sublabel={deltaLabel(
              liveReporting.paidInPeriod,
              liveReporting.prevPaidInPeriod,
              liveReporting.periodLabel,
            )}
            tone="negative"
            icon={<ArrowUpRight className="h-3.5 w-3.5 sm:h-4 sm:w-4" />}
            className="h-full"
          />
        </button>

        <div className="col-span-2 sm:col-span-1">
          <MetricCard
            label={`Net Cash Flow (${liveReporting.periodLabel})`}
            amount={liveReporting.netCashFlow}
            sublabel="Actual received minus paid"
            tone="neutral"
            icon={<Scale className="h-3.5 w-3.5 sm:h-4 sm:w-4" />}
            className="h-full"
          />
        </div>
      </section>

      {/* Recent Payments — Independent Scrollable List */}
      <Card className="border-[var(--border)] bg-[var(--surface)] shadow-2xs overflow-hidden">
        <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
          <div>
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm font-semibold">
                Recent Payments
              </CardTitle>
              <Badge variant="neutral" className="h-5 px-1.5 text-[10px] tabular-nums">
                {allScopedTransactions.length}
              </Badge>
            </div>
            <CardDescription className="text-xs">
              Latest transactions · {activeSourceLabel}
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
          <div className="max-h-[58dvh] overflow-y-auto overscroll-y-auto">
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--surface-subtle)] text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                  <tr>
                    <th className="px-4 py-2.5">Type</th>
                    <th className="px-4 py-2.5">Counterparty / Description</th>
                    <th className="px-4 py-2.5">Method</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Amount</th>
                    <th className="px-4 py-2.5 text-right">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {scopedRecentTransactions.map((tx) => {
                    const display = resolveTransactionDisplay(tx);
                    return (
                    <tr
                      key={tx.id}
                      className="transition-colors hover:bg-[var(--surface-subtle)]/70"
                    >
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span
                          className={cn(
                            "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium",
                            tx.direction === "in"
                              ? "bg-[var(--money-in-bg)] text-[var(--money-in-text)]"
                              : "bg-[var(--money-out-bg)] text-[var(--money-out-text)]",
                          )}
                        >
                          {tx.direction === "in" ? (
                            <ArrowDownLeft className="h-3 w-3" />
                          ) : (
                            <ArrowUpRight className="h-3 w-3" />
                          )}
                          {display.directionLabel}
                        </span>
                      </td>
                      <td className="px-4 py-2.5">
                        <Link
                          href={`/money/${tx.id}`}
                          className="font-semibold text-[var(--foreground)] hover:underline"
                        >
                          {display.title}
                        </Link>
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          {display.categoryLabel} · {tx.workspaceName}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-[var(--muted-foreground)] uppercase">
                        {tx.paymentMethod.replace(/_/g, " ")}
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
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Compact Scrollable List */}
            <div className="divide-y divide-[var(--border)] md:hidden">
              {scopedRecentTransactions.map((tx) => {
                const display = resolveTransactionDisplay(tx);
                return (
                <Link
                  key={tx.id}
                  href={`/money/${tx.id}`}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-[var(--surface-subtle)] active:bg-[var(--surface-subtle)]"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={cn(
                        "flex h-8 w-8 shrink-0 items-center justify-center rounded-xl",
                        tx.direction === "in"
                          ? "bg-[var(--money-in-bg)] text-[var(--money-in-text)]"
                          : "bg-[var(--money-out-bg)] text-[var(--money-out-text)]",
                      )}
                    >
                      {tx.direction === "in" ? (
                        <ArrowDownLeft className="h-4 w-4" />
                      ) : (
                        <ArrowUpRight className="h-4 w-4" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-[var(--foreground)]">
                        {display.title}
                      </div>
                      <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                        {display.categoryLabel} · {formatShortDate(tx.transactionDate)} ·{" "}
                        {tx.paymentMethod.replace(/_/g, " ").toUpperCase()}
                      </div>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div
                      className={cn(
                        "text-xs font-semibold tabular-nums",
                        tx.status === "cancelled"
                          ? "text-[var(--cancelled-text)] line-through"
                          : tx.direction === "in"
                            ? "text-[var(--money-in-text)]"
                            : "text-[var(--money-out-text)]",
                      )}
                    >
                      {tx.direction === "in" ? "+" : "-"}
                      {formatCurrency(tx.amount)}
                    </div>
                    <Badge
                      variant={getTransactionStatusBadgeVariant(tx.status)}
                      className="mt-0.5 h-4 px-1.5 text-[9px]"
                    >
                      {tx.status.replace("_", " ")}
                    </Badge>
                    {(receiptRevision >= 0 && hasGeneratedReceipt(tx.id)) && (
                      <div className="mt-0.5 text-[9px] font-medium text-[var(--primary)]">
                        Receipt ready
                      </div>
                    )}
                  </div>
                </Link>
                );
              })}
            </div>

            {allScopedTransactions.length > visiblePaymentsCount && (
              <div className="border-t border-[var(--border)] bg-[var(--surface-subtle)]/50 px-4 py-2.5 text-center">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setVisiblePaymentsCount((c) => c + 20)}
                  className="text-xs font-medium"
                >
                  Load more ({allScopedTransactions.length - visiblePaymentsCount} remaining)
                </Button>
              </div>
            )}
          </div>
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
