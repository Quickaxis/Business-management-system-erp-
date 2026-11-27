"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDownLeft,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Clock,
  Layers,
  Loader2,
  Lock,
  PieChart,
  Plus,
  Receipt,
  Scale,
  Search,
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
import type {
  PaginatedTransactionsResult,
  ReportsPageData,
} from "@/lib/data/business-queries";
import { formatCurrency } from "@/lib/format";
import {
  COMPACT_SELECT_CLASS,
  getObligationStatusBadgeVariant,
  getTransactionStatusBadgeVariant,
  MODULE_ICON_TONES,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import { PAYMENT_METHODS } from "@/lib/validation/business-constants";
import type { DateRangePreset } from "@/types/workspace";

const PERIOD_OPTIONS: { id: DateRangePreset; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "week", label: "This Week" },
  { id: "month", label: "This Month" },
  { id: "last_month", label: "Last Month" },
  { id: "year", label: "This Year" },
  { id: "custom", label: "Custom Range" },
];

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(d);
}

export function ReportsView({
  data,
  schemaPending,
  errorMessage,
  activePreset,
  customFrom,
  customTo,
  selectedWorkspaceFilter,
}: {
  data: ReportsPageData;
  schemaPending: boolean;
  errorMessage?: string;
  activePreset: DateRangePreset;
  customFrom: string;
  customTo: string;
  selectedWorkspaceFilter: string;
}) {
  const router = useRouter();
  const { workspaces, activeWorkspace, openQuickCapture } = useWorkspace();

  const isConsolidated = activeWorkspace.kind === "consolidated";
  const companies = React.useMemo(
    () => workspaces.filter((w) => w.kind === "company"),
    [workspaces],
  );

  const [fromInput, setFromInput] = React.useState(customFrom);
  const [toInput, setToInput] = React.useState(customTo);

  // Server-backed paginated Transaction History state (remounted via key on scope/period change)
  const [txPage, setTxPage] = React.useState<PaginatedTransactionsResult>(
    data.transactionPage,
  );
  const [txSearch, setTxSearch] = React.useState("");
  const [personFilter, setPersonFilter] = React.useState("all");
  const [categoryFilter, setCategoryFilter] = React.useState("all");
  const [methodFilter, setMethodFilter] = React.useState("all");
  const [loadingPage, setLoadingPage] = React.useState(false);

  const fetchTransactionPage = React.useCallback(
    async ({
      page,
      q,
      personId,
      category,
      method,
    }: {
      page: number;
      q: string;
      personId: string;
      category: string;
      method: string;
    }) => {
      setLoadingPage(true);
      try {
        const params = new URLSearchParams();
        params.set("period", activePreset);
        if (activePreset === "custom" && customFrom && customTo) {
          params.set("from", customFrom);
          params.set("to", customTo);
        }
        if (isConsolidated && selectedWorkspaceFilter !== "all") {
          params.set("ws", selectedWorkspaceFilter);
        }
        params.set("page", String(page));
        params.set("pageSize", String(data.transactionPage.pageSize || 25));
        if (q.trim()) params.set("q", q.trim());
        if (personId !== "all") params.set("personId", personId);
        if (category !== "all") params.set("category", category);
        if (method !== "all") params.set("method", method);

        const res = await fetch(`/api/reports/transactions?${params.toString()}`);
        if (res.ok) {
          const payload = (await res.json()) as PaginatedTransactionsResult;
          setTxPage(payload);
        }
      } finally {
        setLoadingPage(false);
      }
    },
    [
      activePreset,
      customFrom,
      customTo,
      isConsolidated,
      selectedWorkspaceFilter,
      data.transactionPage.pageSize,
    ],
  );

  function pushParams(next: {
    period?: DateRangePreset;
    from?: string;
    to?: string;
    ws?: string;
  }) {
    const params = new URLSearchParams();
    const p = next.period ?? activePreset;
    const w = next.ws ?? selectedWorkspaceFilter;
    const f = next.from ?? fromInput;
    const t = next.to ?? toInput;

    params.set("period", p);
    if (p === "custom" && f && t) {
      params.set("from", f);
      params.set("to", t);
    }
    if (isConsolidated && w && w !== "all") {
      params.set("ws", w);
    }
    router.push(`/reports?${params.toString()}`);
  }

  const hasTransactionsInPeriod =
    data.transactionPage.totalCount > 0 ||
    data.overview.receivedInPeriod > 0 ||
    data.overview.paidInPeriod > 0 ||
    data.overview.pendingTxCount > 0;

  const categoryOptions = React.useMemo(() => {
    const set = new Set<string>();
    for (const c of data.byCategory) {
      if (c.category) set.add(c.category);
    }
    return Array.from(set).sort();
  }, [data.byCategory]);

  const receivables = data.outstandingObligations.filter(
    (o) => o.direction === "receivable",
  );
  const payables = data.outstandingObligations.filter(
    (o) => o.direction === "payable",
  );

  const selectedCompanyName =
    isConsolidated && selectedWorkspaceFilter !== "all"
      ? companies.find((c) => c.id === selectedWorkspaceFilter)?.name ??
        activeWorkspace.name
      : activeWorkspace.name;

  const startRow =
    txPage.totalCount === 0 ? 0 : (txPage.page - 1) * txPage.pageSize + 1;
  const endRow = Math.min(txPage.totalCount, txPage.page * txPage.pageSize);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div
            className={cn(
              "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border",
              MODULE_ICON_TONES.reports,
            )}
          >
            <PieChart className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
                Reports
              </h1>
              <Badge variant="lavender">{selectedCompanyName}</Badge>
              {activeWorkspace.kind === "personal" && (
                <Badge variant="info">
                  <Lock className="h-3 w-3" />
                  Personal · Isolated
                </Badge>
              )}
              {isConsolidated && selectedWorkspaceFilter === "all" && (
                <Badge variant="yellow">
                  <Layers className="h-3 w-3" />
                  Consolidated (Excludes Personal)
                </Badge>
              )}
            </div>
            <p className="mt-1 text-xs sm:text-sm text-[var(--muted-foreground)]">
              SQL-aggregated financial totals, workspace comparisons, categories,
              balances, and paginated ledger history ({data.periodLabel}).
            </p>
          </div>
        </div>
      </div>

      {(schemaPending || errorMessage) && (
        <SchemaPendingNotice
          moduleName="Reports"
          schemaPending={schemaPending}
          errorMessage={errorMessage}
          onRetry={() => router.refresh()}
        />
      )}

      {/* Period & Workspace Filters */}
      <Card>
        <CardContent className="p-3.5 space-y-3">
          <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-1 rounded-[12px] border border-[var(--border)] bg-[var(--surface-subtle)]/50 p-1">
              {PERIOD_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => pushParams({ period: opt.id })}
                  className={cn(
                    "rounded-lg px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
                    activePreset === opt.id
                      ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "text-[var(--muted-foreground)] hover:bg-[var(--surface)] hover:text-[var(--foreground)]",
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {isConsolidated && companies.length > 0 && (
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-[var(--muted-foreground)]">
                  Company:
                </span>
                <select
                  value={selectedWorkspaceFilter}
                  onChange={(e) => pushParams({ ws: e.target.value })}
                  aria-label="Filter reports by company"
                  className={COMPACT_SELECT_CLASS}
                >
                  <option value="all">All Companies (Consolidated)</option>
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {activePreset === "custom" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!fromInput || !toInput) return;
                pushParams({ period: "custom", from: fromInput, to: toInput });
              }}
              className="flex flex-wrap items-center gap-2 pt-1 border-t border-[var(--border)]"
            >
              <Input
                type="date"
                value={fromInput}
                onChange={(e) => setFromInput(e.target.value)}
                className="h-8 w-auto text-xs"
                aria-label="Report start date"
              />
              <span className="text-xs text-[var(--muted-foreground)]">to</span>
              <Input
                type="date"
                value={toInput}
                onChange={(e) => setToInput(e.target.value)}
                className="h-8 w-auto text-xs"
                aria-label="Report end date"
              />
              <Button type="submit" size="sm" variant="secondary">
                Apply Range
              </Button>
            </form>
          )}
        </CardContent>
      </Card>

      {/* Section A: Financial Overview (SQL aggregated) */}
      <section aria-label="Financial overview" className="space-y-3">
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-6">
          <MetricCard
            label="Money In"
            amount={data.overview.receivedInPeriod}
            sublabel={data.periodLabel}
            tone="positive"
            icon={<ArrowDownLeft className="h-3.5 w-3.5" />}
          />
          <MetricCard
            label="Money Out"
            amount={data.overview.paidInPeriod}
            sublabel={data.periodLabel}
            tone="negative"
            icon={<ArrowUpRight className="h-3.5 w-3.5" />}
          />
          <MetricCard
            label="Net Cash Flow"
            amount={data.overview.netCashFlow}
            sublabel="In minus Out (not profit)"
            tone="neutral"
            icon={<Scale className="h-3.5 w-3.5" />}
            className="col-span-2 lg:col-span-1"
          />
          <MetricCard
            label="Pending Payments"
            amount={
              data.overview.pendingInTotal + data.overview.pendingOutTotal
            }
            sublabel={`${data.overview.pendingTxCount} uncompleted`}
            tone="warning"
            icon={<Clock className="h-3.5 w-3.5" />}
          />
          <MetricCard
            label="Receivables"
            amount={data.overview.totalReceivables}
            sublabel={`${data.overview.receivablesCount} open`}
            tone="yellow"
            icon={<Receipt className="h-3.5 w-3.5" />}
          />
          <MetricCard
            label="Payables"
            amount={data.overview.totalPayables}
            sublabel={`${data.overview.payablesCount} open`}
            tone="lavender"
            icon={<Clock className="h-3.5 w-3.5" />}
          />
        </div>

        {!hasTransactionsInPeriod && !schemaPending && (
          <Card tone="subtle" className="px-4 py-3.5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-0.5">
                <div className="text-sm font-semibold text-[var(--foreground)]">
                  No financial activity for {data.periodLabel}
                </div>
                <p className="text-xs text-[var(--muted-foreground)]">
                  Record your first incoming payment or business expense in{" "}
                  <Link href="/money" className="underline text-[var(--foreground)]">
                    Money
                  </Link>{" "}
                  or Quick Capture to populate category breakdowns and reports.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <Link
                  href="/money"
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  Open Money
                </Link>
                <Button size="sm" onClick={() => openQuickCapture("money_out")}>
                  <Plus className="h-3.5 w-3.5 text-[var(--sidebar-accent)]" />
                  Quick Capture
                </Button>
              </div>
            </div>
          </Card>
        )}
      </section>

      {/* Section B: Monthly Cash Flow */}
      <CashFlowChart
        data={data.monthlyCashFlow}
        workspaceName={selectedCompanyName}
      />

      {/* Section C & D: Workspace Comparison + Category Breakdown */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="border-b border-[var(--border)] bg-[var(--payable-bg)]/45 pb-3">
            <CardTitle className="text-[var(--payable-text)]">
              Workspace Comparison
            </CardTitle>
            <CardDescription>
              Actual Money In vs. Money Out ({data.periodLabel}
              {isConsolidated ? " · Personal excluded" : ""})
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-3 divide-y divide-[var(--border)] text-xs">
            {data.byWorkspace.length === 0 ? (
              <p className="py-5 text-center text-[var(--muted-foreground)]">
                No workspaces in scope.
              </p>
            ) : (
              <>
                {data.byWorkspace.map((row) => (
                  <div
                    key={row.workspaceId}
                    className="flex items-center justify-between gap-3 py-3"
                  >
                    <div>
                      <div className="font-semibold text-[var(--foreground)]">
                        {row.workspaceName}
                      </div>
                      <div className="text-[11px] text-[var(--muted-foreground)]">
                        {row.txCount} settled
                        {row.pendingCount > 0
                          ? ` · ${row.pendingCount} pending`
                          : ""}
                      </div>
                    </div>
                    <div className="text-right tabular-nums space-y-0.5">
                      <div className="text-[var(--money-in-text)]">
                        In: {formatCurrency(row.received)}
                      </div>
                      <div className="text-[var(--money-out-text)]">
                        Out: {formatCurrency(row.paid)}
                      </div>
                      <div
                        className={cn(
                          "font-semibold",
                          row.netCashFlow >= 0
                            ? "text-[var(--net-text)]"
                            : "text-[var(--money-out-text)]",
                        )}
                      >
                        Net: {formatCurrency(row.netCashFlow)}
                      </div>
                    </div>
                  </div>
                ))}

                {data.byWorkspace.length > 1 && (
                  <div className="flex items-center justify-between gap-3 pt-3 font-semibold text-[var(--foreground)]">
                    <span>All Companies Consolidated Total</span>
                    <div className="text-right tabular-nums space-y-0.5">
                      <div className="text-[var(--money-in-text)]">
                        In: {formatCurrency(data.overview.receivedInPeriod)}
                      </div>
                      <div className="text-[var(--money-out-text)]">
                        Out: {formatCurrency(data.overview.paidInPeriod)}
                      </div>
                      <div className="text-[var(--net-text)]">
                        Net: {formatCurrency(data.overview.netCashFlow)}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="border-b border-[var(--border)] bg-[var(--net-bg)]/45 pb-3">
            <CardTitle className="text-[var(--net-text)]">
              Category Breakdown
            </CardTitle>
            <CardDescription>
              Actual inflows and outflows grouped by category ({data.periodLabel})
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-3 divide-y divide-[var(--border)] text-xs">
            {data.byCategory.length === 0 ? (
              <p className="py-5 text-center text-[var(--muted-foreground)]">
                No category entries recorded for {data.periodLabel.toLowerCase()}.
              </p>
            ) : (
              data.byCategory.map((cat) => (
                <div
                  key={cat.category}
                  className="flex items-center justify-between gap-3 py-2.5"
                >
                  <span className="font-medium text-[var(--foreground)]">
                    {cat.category}
                  </span>
                  <div className="flex items-center gap-4 tabular-nums">
                    <span className="text-[var(--money-in-text)]">
                      +{formatCurrency(cat.received)}
                    </span>
                    <span className="text-[var(--money-out-text)]">
                      -{formatCurrency(cat.paid)}
                    </span>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* Section E: Outstanding Balances */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
          <div>
            <CardTitle>Outstanding Balances</CardTitle>
            <CardDescription>
              Open & partial receivables ({receivables.length}) and payables (
              {payables.length})
              {data.outstandingObligationsCount > data.outstandingObligations.length
                ? ` · Showing first ${data.outstandingObligations.length} of ${data.outstandingObligationsCount}`
                : ""}
            </CardDescription>
          </div>
          <Link
            href="/money?tab=receivables"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Manage in Money
          </Link>
        </CardHeader>
        <CardContent className="pt-3">
          {data.outstandingObligations.length === 0 ? (
            <p className="py-4 text-center text-xs text-[var(--muted-foreground)]">
              No open receivables or payables in this scope.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {data.outstandingObligations.map((ob) => {
                const isRec = ob.direction === "receivable";
                return (
                  <div
                    key={ob.id}
                    className={cn(
                      "rounded-xl border p-3 text-xs space-y-1.5",
                      isRec
                        ? "border-[var(--receivable-border)] bg-[var(--receivable-bg)]/45"
                        : "border-[var(--payable-border)] bg-[var(--payable-bg)]/45",
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-[var(--foreground)]">
                          {ob.title}
                        </div>
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          {ob.personName ?? ob.workspaceName}
                          {ob.dueDate ? ` · Due ${ob.dueDate}` : " · No due date"}
                        </div>
                      </div>
                      <Badge variant={getObligationStatusBadgeVariant(ob.status)}>
                        {isRec ? "Receivable" : "Payable"}
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between pt-1 tabular-nums">
                      <span className="text-[var(--muted-foreground)]">
                        Settled {formatCurrency(ob.settledAmount)} /{" "}
                        {formatCurrency(ob.expectedAmount)}
                      </span>
                      <span
                        className={cn(
                          "font-semibold",
                          isRec
                            ? "text-[var(--receivable-text)]"
                            : "text-[var(--payable-text)]",
                        )}
                      >
                        Remaining: {formatCurrency(ob.remainingAmount)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Section F: Server-Paginated Transaction History */}
      <Card>
        <CardHeader className="border-b border-[var(--border)] pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2">
                <span>Transaction History ({txPage.totalCount})</span>
                {loadingPage && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--muted-foreground)]" />
                )}
              </CardTitle>
              <CardDescription>
                Server-filtered & paginated transactions in {data.periodLabel}
              </CardDescription>
            </div>
            {txPage.totalCount > 0 && (
              <span className="text-xs text-[var(--muted-foreground)] tabular-nums">
                Showing {startRow}–{endRow} of {txPage.totalCount}
              </span>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              fetchTransactionPage({
                page: 1,
                q: txSearch,
                personId: personFilter,
                category: categoryFilter,
                method: methodFilter,
              });
            }}
            className="pt-2 grid grid-cols-1 gap-2 sm:grid-cols-12"
          >
            <div className="relative sm:col-span-5 flex gap-1.5">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--muted-foreground)]" />
                <Input
                  value={txSearch}
                  onChange={(e) => setTxSearch(e.target.value)}
                  placeholder="Search purpose, category, reference..."
                  className="pl-9"
                />
              </div>
              <Button type="submit" size="sm" variant="outline">
                Search
              </Button>
            </div>
            <div className="sm:col-span-3">
              <select
                value={personFilter}
                onChange={(e) => {
                  const val = e.target.value;
                  setPersonFilter(val);
                  fetchTransactionPage({
                    page: 1,
                    q: txSearch,
                    personId: val,
                    category: categoryFilter,
                    method: methodFilter,
                  });
                }}
                aria-label="Filter transactions by person"
                className={cn(COMPACT_SELECT_CLASS, "w-full")}
              >
                <option value="all">All people</option>
                {data.peopleFilterOptions.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.fullName}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <select
                value={categoryFilter}
                onChange={(e) => {
                  const val = e.target.value;
                  setCategoryFilter(val);
                  fetchTransactionPage({
                    page: 1,
                    q: txSearch,
                    personId: personFilter,
                    category: val,
                    method: methodFilter,
                  });
                }}
                aria-label="Filter transactions by category"
                className={cn(COMPACT_SELECT_CLASS, "w-full")}
              >
                <option value="all">All categories</option>
                {categoryOptions.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <select
                value={methodFilter}
                onChange={(e) => {
                  const val = e.target.value;
                  setMethodFilter(val);
                  fetchTransactionPage({
                    page: 1,
                    q: txSearch,
                    personId: personFilter,
                    category: categoryFilter,
                    method: val,
                  });
                }}
                aria-label="Filter transactions by payment method"
                className={cn(COMPACT_SELECT_CLASS, "w-full")}
              >
                <option value="all">All methods</option>
                {PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {m.replace("_", " ").toUpperCase()}
                  </option>
                ))}
              </select>
            </div>
          </form>
        </CardHeader>

        <CardContent className="pt-3 divide-y divide-[var(--border)] text-xs">
          {txPage.items.length === 0 ? (
            <p className="py-5 text-center text-[var(--muted-foreground)]">
              No transactions match the selected period and filters.
            </p>
          ) : (
            txPage.items.map((tx) => (
              <Link
                key={tx.id}
                href={`/money/${tx.id}`}
                className="flex items-center justify-between gap-3 rounded-lg px-2 -mx-2 py-2.5 transition-colors hover:bg-[var(--surface-subtle)]/70"
              >
                <div className="min-w-0">
                  <div className="truncate font-semibold text-[var(--foreground)]">
                    {tx.purpose}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                    {formatShortDate(tx.transactionDate)} ·{" "}
                    {tx.personName ?? tx.workspaceName} · {tx.category} ·{" "}
                    {tx.paymentMethod.replace("_", " ").toUpperCase()}
                  </div>
                </div>
                <div className="shrink-0 text-right space-y-0.5">
                  <div
                    className={cn(
                      "font-semibold tabular-nums",
                      tx.direction === "in"
                        ? "text-[var(--money-in-text)]"
                        : "text-[var(--money-out-text)]",
                    )}
                  >
                    {tx.direction === "in" ? "+" : "-"}
                    {formatCurrency(tx.amount)}
                  </div>
                  <Badge variant={getTransactionStatusBadgeVariant(tx.status)}>
                    {tx.status.replace("_", " ")}
                  </Badge>
                </div>
              </Link>
            ))
          )}

          {txPage.totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-3">
              <span className="text-[11px] text-[var(--muted-foreground)] tabular-nums">
                Page {txPage.page} of {txPage.totalPages} ({txPage.totalCount}{" "}
                total records)
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={loadingPage || txPage.page <= 1}
                  onClick={() =>
                    fetchTransactionPage({
                      page: txPage.page - 1,
                      q: txSearch,
                      personId: personFilter,
                      category: categoryFilter,
                      method: methodFilter,
                    })
                  }
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Previous
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={loadingPage || txPage.page >= txPage.totalPages}
                  onClick={() =>
                    fetchTransactionPage({
                      page: txPage.page + 1,
                      q: txSearch,
                      personId: personFilter,
                      category: categoryFilter,
                      method: methodFilter,
                    })
                  }
                >
                  Next
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function ReportsCacheSync({
  data,
  schemaPending,
  errorMessage,
  variantKey,
}: {
  data: ReportsPageData;
  schemaPending: boolean;
  errorMessage?: string;
  variantKey: string;
}) {
  return (
    <ModuleCacheSync
      moduleKey="reports"
      variantKey={variantKey}
      data={data}
      schemaPending={schemaPending}
      errorMessage={errorMessage}
    />
  );
}

export function ReportsCachedFallback({
  activePreset = "month",
  customFrom = "",
  customTo = "",
  selectedWorkspaceFilter = "all",
}: {
  activePreset?: DateRangePreset;
  customFrom?: string;
  customTo?: string;
  selectedWorkspaceFilter?: string;
}) {
  const variantKey = `${activePreset}|${customFrom}|${customTo}|${selectedWorkspaceFilter}`;
  const cached = useCachedModuleSnapshot<ReportsPageData>(
    "reports",
    variantKey,
  );
  if (!cached) {
    return (
      <InlineRoutePendingState
        title="Reports"
        description="Computing period cash flow totals and ledger breakdown..."
      />
    );
  }
  return (
    <>
      <BackgroundSyncBanner />
      <ReportsView
        data={cached.data}
        schemaPending={cached.schemaPending}
        activePreset={activePreset}
        customFrom={customFrom}
        customTo={customTo}
        selectedWorkspaceFilter={selectedWorkspaceFilter}
      />
    </>
  );
}
