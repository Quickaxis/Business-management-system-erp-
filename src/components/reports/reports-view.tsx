"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDownLeft,
  ArrowDownUp,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  FileSpreadsheet,
  FolderKanban,
  Layers,
  Loader2,
  Lock,
  PieChart,
  Plus,
  Receipt,
  Scale,
  Search,
  TrendingDown,
  TrendingUp,
  Users,
  X,
} from "lucide-react";
import {
  BackgroundSyncBanner,
  ModuleCacheSync,
  useCachedModuleSnapshot,
} from "@/components/cache/module-cache-bridge";
import { MetricCard } from "@/components/dashboard/metric-card";
import { SchemaPendingNotice } from "@/components/feedback/schema-pending-notice";
import { InlineRoutePendingState } from "@/components/feedback/status-states";
import { AdvancedCashFlowChart } from "@/components/reports/advanced-cashflow-chart";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useWorkspace } from "@/context/workspace-context";
import type {
  PaginatedTransactionsResult,
  ReportsPageData,
} from "@/lib/data/business-queries";
import { formatCurrency } from "@/lib/format";
import type {
  PeriodComparisonMetric,
  ReportDirectionFilter,
  ReportExportDataset,
  ReportExportFormat,
  ReportSortDir,
  ReportSortField,
} from "@/lib/reports/report-utils";
import {
  COMPACT_SELECT_CLASS,
  getObligationStatusBadgeVariant,
  getTransactionStatusBadgeVariant,
  MODULE_ICON_TONES,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import { PAYMENT_METHODS } from "@/lib/validation/business-constants";
import type { ComparisonMode, DateRangePreset } from "@/types/workspace";

const PERIOD_OPTIONS: { id: DateRangePreset; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "week", label: "This Week" },
  { id: "month", label: "This Month" },
  { id: "last_month", label: "Last Month" },
  { id: "quarter", label: "This Quarter" },
  { id: "year", label: "This Year" },
  { id: "custom", label: "Custom" },
];

const COMPARE_OPTIONS: { id: ComparisonMode; label: string }[] = [
  { id: "previous_period", label: "vs Prior Period" },
  { id: "previous_month", label: "vs Previous Month" },
  { id: "previous_year", label: "vs Previous Year" },
];

type ReportSectionTab = "overview" | "categories" | "people_projects" | "budgets" | "transactions";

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

function ComparisonDeltaLine({
  comparison,
  compareLabel,
  invertGood,
}: {
  comparison: PeriodComparisonMetric;
  compareLabel: string;
  invertGood?: boolean;
}) {
  if (comparison.previous === 0 && comparison.current === 0) {
    return (
      <div className="text-[11px] text-[var(--muted-foreground)]">
        No activity {compareLabel.toLowerCase()}
      </div>
    );
  }

  const isPositiveDelta = comparison.delta > 0;
  const isNeutral = comparison.delta === 0;
  const isGood = invertGood ? !isPositiveDelta : isPositiveDelta;

  return (
    <div
      className={cn(
        "flex items-center gap-1 text-[11px] font-medium tabular-nums",
        isNeutral
          ? "text-[var(--muted-foreground)]"
          : isGood
            ? "text-[var(--money-in-text)]"
            : "text-[var(--money-out-text)]",
      )}
    >
      {!isNeutral &&
        (isPositiveDelta ? (
          <TrendingUp className="h-3 w-3 shrink-0" />
        ) : (
          <TrendingDown className="h-3 w-3 shrink-0" />
        ))}
      <span>
        {comparison.delta >= 0 ? "+" : ""}
        {formatCurrency(comparison.delta)}
        {comparison.percentChange !== null
          ? ` (${comparison.percentChange >= 0 ? "+" : ""}${comparison.percentChange}%)`
          : " (New)"}
      </span>
      <span className="text-[var(--muted-foreground)] font-normal truncate">
        {compareLabel}
      </span>
    </div>
  );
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

  const [sectionTab, setSectionTab] =
    React.useState<ReportSectionTab>("overview");
  const [fromInput, setFromInput] = React.useState(customFrom);
  const [toInput, setToInput] = React.useState(customTo);

  // Server-backed paginated Transaction History state
  const [txPage, setTxPage] = React.useState<PaginatedTransactionsResult>(
    data.transactionPage,
  );
  const [txSearch, setTxSearch] = React.useState("");
  const [directionFilter, setDirectionFilter] =
    React.useState<ReportDirectionFilter>(data.activeFilters.direction);
  const [personFilter, setPersonFilter] = React.useState(
    data.activeFilters.personId,
  );
  const [projectFilter, setProjectFilter] = React.useState(
    data.activeFilters.projectId,
  );
  const [categoryFilter, setCategoryFilter] = React.useState(
    data.activeFilters.category,
  );
  const [methodFilter, setMethodFilter] = React.useState(
    data.activeFilters.paymentMethod,
  );
  const [sortBy, setSortBy] =
    React.useState<ReportSortField>("transaction_date");
  const [sortDir, setSortDir] = React.useState<ReportSortDir>("desc");
  const [loadingPage, setLoadingPage] = React.useState(false);

  const fetchTransactionPage = React.useCallback(
    async ({
      page,
      q,
      direction,
      personId,
      projectId,
      category,
      method,
      nextSortBy,
      nextSortDir,
    }: {
      page: number;
      q: string;
      direction: ReportDirectionFilter;
      personId: string;
      projectId: string;
      category: string;
      method: string;
      nextSortBy: ReportSortField;
      nextSortDir: ReportSortDir;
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
        if (direction !== "all") params.set("direction", direction);
        if (personId !== "all") params.set("personId", personId);
        if (projectId !== "all") params.set("projectId", projectId);
        if (category !== "all") params.set("category", category);
        if (method !== "all") params.set("method", method);
        params.set("sortBy", nextSortBy);
        params.set("sortDir", nextSortDir);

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
    compare?: ComparisonMode;
    from?: string;
    to?: string;
    ws?: string;
    direction?: ReportDirectionFilter;
    category?: string;
    personId?: string;
    projectId?: string;
    method?: string;
  }) {
    const params = new URLSearchParams();
    const p = next.period ?? activePreset;
    const cmp = next.compare ?? data.compareMode;
    const w = next.ws ?? selectedWorkspaceFilter;
    const f = next.from ?? fromInput;
    const t = next.to ?? toInput;
    const dir = next.direction ?? directionFilter;
    const cat = next.category ?? categoryFilter;
    const pid = next.personId ?? personFilter;
    const prid = next.projectId ?? projectFilter;
    const m = next.method ?? methodFilter;

    params.set("period", p);
    if (cmp !== "previous_period") params.set("compare", cmp);
    if (p === "custom" && f && t) {
      params.set("from", f);
      params.set("to", t);
    }
    if (isConsolidated && w && w !== "all") params.set("ws", w);
    if (dir !== "all") params.set("direction", dir);
    if (cat !== "all") params.set("category", cat);
    if (pid !== "all") params.set("personId", pid);
    if (prid !== "all") params.set("projectId", prid);
    if (m !== "all") params.set("method", m);

    router.push(`/reports?${params.toString()}`);
  }

  function buildExportUrl(
    format: ReportExportFormat,
    dataset: ReportExportDataset,
  ): string {
    const params = new URLSearchParams();
    params.set("format", format);
    params.set("dataset", dataset);
    params.set("period", activePreset);
    params.set("compare", data.compareMode);
    if (activePreset === "custom" && customFrom && customTo) {
      params.set("from", customFrom);
      params.set("to", customTo);
    }
    if (isConsolidated && selectedWorkspaceFilter !== "all") {
      params.set("ws", selectedWorkspaceFilter);
    }
    if (directionFilter !== "all") params.set("direction", directionFilter);
    if (categoryFilter !== "all") params.set("category", categoryFilter);
    if (personFilter !== "all") params.set("personId", personFilter);
    if (projectFilter !== "all") params.set("projectId", projectFilter);
    if (methodFilter !== "all") params.set("method", methodFilter);
    if (txSearch.trim()) params.set("q", txSearch.trim());
    params.set("sortBy", sortBy);
    params.set("sortDir", sortDir);
    return `/api/reports/export?${params.toString()}`;
  }

  function triggerExportDownload(
    format: ReportExportFormat,
    dataset: ReportExportDataset,
  ) {
    window.location.assign(buildExportUrl(format, dataset));
  }

  function toggleSort(column: ReportSortField) {
    const nextDir: ReportSortDir =
      sortBy === column && sortDir === "desc" ? "asc" : "desc";
    setSortBy(column);
    setSortDir(nextDir);
    void fetchTransactionPage({
      page: 1,
      q: txSearch,
      direction: directionFilter,
      personId: personFilter,
      projectId: projectFilter,
      category: categoryFilter,
      method: methodFilter,
      nextSortBy: column,
      nextSortDir: nextDir,
    });
  }

  const hasDimensionFilter =
    directionFilter !== "all" ||
    categoryFilter !== "all" ||
    personFilter !== "all" ||
    projectFilter !== "all" ||
    methodFilter !== "all";

  const hasTransactionsInPeriod =
    data.transactionPage.totalCount > 0 ||
    data.overview.receivedInPeriod > 0 ||
    data.overview.paidInPeriod > 0 ||
    data.overview.pendingTxCount > 0;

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
                Financial Reports & Exports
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
              IST-accurate period analysis, category shares, People & Project ledgers, comparisons ({data.compareLabel}), and Excel/CSV exports.
            </p>
          </div>
        </div>

        {/* Export Menu */}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={schemaPending}
            onClick={() => triggerExportDownload("csv", "transactions")}
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="sm" disabled={schemaPending}>
                <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--sidebar-accent)]" />
                Export Excel / Reports
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-[260px]">
              <DropdownMenuLabel>Excel Multi-Sheet & CSV Exports</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => triggerExportDownload("excel", "summary")}
              >
                Full Report Workbook (.xls · All Sheets)
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => triggerExportDownload("excel", "transactions")}
              >
                Filtered Transactions (.xls)
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => triggerExportDownload("csv", "summary")}
              >
                Financial Summary (.csv)
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => triggerExportDownload("csv", "categories")}
              >
                Category Breakdown (.csv)
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => triggerExportDownload("csv", "monthly")}
              >
                Monthly Cash Flow (.csv)
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => triggerExportDownload("csv", "people")}
              >
                People Financial Report (.csv)
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => triggerExportDownload("csv", "projects")}
              >
                Project Financial Report (.csv)
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => triggerExportDownload("csv", "budgets")}
              >
                Budget vs Actual Report (.csv)
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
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

      {/* Period, Comparison & Multi-Dimension Filters */}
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

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={data.compareMode}
                onChange={(e) =>
                  pushParams({ compare: e.target.value as ComparisonMode })
                }
                aria-label="Comparison baseline"
                className={COMPACT_SELECT_CLASS}
              >
                {COMPARE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>

              {isConsolidated && companies.length > 0 && (
                <select
                  value={selectedWorkspaceFilter}
                  onChange={(e) => pushParams({ ws: e.target.value })}
                  aria-label="Filter reports by company"
                  className={COMPACT_SELECT_CLASS}
                >
                  <option value="all">All Companies</option>
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {activePreset === "custom" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!fromInput || !toInput) return;
                pushParams({ period: "custom", from: fromInput, to: toInput });
              }}
              className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--border)]"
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

          {/* Dimension Filters synced cleanly across KPI totals, breakdowns, and exports */}
          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[var(--border)] sm:grid-cols-3 lg:grid-cols-6">
            <select
              value={directionFilter}
              onChange={(e) => {
                const next = e.target.value as ReportDirectionFilter;
                setDirectionFilter(next);
                pushParams({ direction: next });
              }}
              aria-label="Filter by direction"
              className={COMPACT_SELECT_CLASS}
            >
              <option value="all">All Directions</option>
              <option value="in">Money In Only</option>
              <option value="out">Money Out Only</option>
            </select>

            <select
              value={categoryFilter}
              onChange={(e) => {
                const val = e.target.value;
                setCategoryFilter(val);
                pushParams({ category: val });
              }}
              aria-label="Filter by category"
              className={COMPACT_SELECT_CLASS}
            >
              <option value="all">All Categories</option>
              {data.categoryFilterOptions.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>

            <select
              value={personFilter}
              onChange={(e) => {
                const val = e.target.value;
                setPersonFilter(val);
                pushParams({ personId: val });
              }}
              aria-label="Filter by person"
              className={COMPACT_SELECT_CLASS}
            >
              <option value="all">All People</option>
              {data.peopleFilterOptions.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.fullName}
                </option>
              ))}
            </select>

            <select
              value={projectFilter}
              onChange={(e) => {
                const val = e.target.value;
                setProjectFilter(val);
                pushParams({ projectId: val });
              }}
              aria-label="Filter by project"
              className={COMPACT_SELECT_CLASS}
            >
              <option value="all">All Projects</option>
              {data.projectFilterOptions.map((pr) => (
                <option key={pr.id} value={pr.id}>
                  {pr.name}
                </option>
              ))}
            </select>

            <select
              value={methodFilter}
              onChange={(e) => {
                const val = e.target.value;
                setMethodFilter(val);
                pushParams({ method: val });
              }}
              aria-label="Filter by payment method"
              className={COMPACT_SELECT_CLASS}
            >
              <option value="all">All Methods</option>
              {PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>
                  {m.replace("_", " ").toUpperCase()}
                </option>
              ))}
            </select>

            {hasDimensionFilter ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setDirectionFilter("all");
                  setCategoryFilter("all");
                  setPersonFilter("all");
                  setProjectFilter("all");
                  setMethodFilter("all");
                  pushParams({
                    direction: "all",
                    category: "all",
                    personId: "all",
                    projectId: "all",
                    method: "all",
                  });
                }}
                className="h-9 text-xs"
              >
                <X className="h-3.5 w-3.5" />
                Reset Filters
              </Button>
            ) : (
              <div className="hidden lg:flex items-center px-2 text-[11px] text-[var(--muted-foreground)]">
                India IST (UTC+5:30)
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Financial Overview Strip + Period Comparison */}
      <section aria-label="Financial overview" className="space-y-3">
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-6">
          <Card className="p-3.5 space-y-1.5 border-[var(--money-in-border)] bg-[var(--money-in-bg)]/35">
            <div className="flex items-center justify-between text-[11px] font-medium text-[var(--money-in-text)]">
              <span>Money In</span>
              <ArrowDownLeft className="h-3.5 w-3.5" />
            </div>
            <div className="text-lg sm:text-xl font-semibold tabular-nums text-[var(--foreground)]">
              {formatCurrency(data.overview.receivedInPeriod)}
            </div>
            <ComparisonDeltaLine
              comparison={data.comparison.received}
              compareLabel={data.compareLabel}
            />
          </Card>

          <Card className="p-3.5 space-y-1.5 border-[var(--money-out-border)] bg-[var(--money-out-bg)]/35">
            <div className="flex items-center justify-between text-[11px] font-medium text-[var(--money-out-text)]">
              <span>Money Out</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </div>
            <div className="text-lg sm:text-xl font-semibold tabular-nums text-[var(--foreground)]">
              {formatCurrency(data.overview.paidInPeriod)}
            </div>
            <ComparisonDeltaLine
              comparison={data.comparison.paid}
              compareLabel={data.compareLabel}
              invertGood
            />
          </Card>

          <Card className="col-span-2 lg:col-span-1 p-3.5 space-y-1.5 border-[var(--net-border)] bg-[var(--net-bg)]/35">
            <div className="flex items-center justify-between text-[11px] font-medium text-[var(--net-text)]">
              <span>Net Cash Flow</span>
              <Scale className="h-3.5 w-3.5" />
            </div>
            <div className="text-lg sm:text-xl font-semibold tabular-nums text-[var(--foreground)]">
              {formatCurrency(data.overview.netCashFlow)}
            </div>
            <ComparisonDeltaLine
              comparison={data.comparison.netCashFlow}
              compareLabel={data.compareLabel}
            />
          </Card>

          <MetricCard
            label="Pending (Period)"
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
                  No financial activity matching filters ({data.periodLabel})
                </div>
                <p className="text-xs text-[var(--muted-foreground)]">
                  Record an incoming or outgoing payment in{" "}
                  <Link href="/money" className="underline text-[var(--foreground)]">
                    Money
                  </Link>{" "}
                  or adjust the date/dimension filters above.
                </p>
              </div>
              <Button size="sm" onClick={() => openQuickCapture("money_out")}>
                <Plus className="h-3.5 w-3.5 text-[var(--sidebar-accent)]" />
                Quick Capture
              </Button>
            </div>
          </Card>
        )}
      </section>

      {/* Report Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border)] pb-3">
        {(
          [
            { id: "overview", label: "Income, Expense & Monthly Flow" },
            { id: "categories", label: `Categories (${data.categoryBreakdown.length})` },
            { id: "people_projects", label: "People & Projects" },
            { id: "budgets", label: `Budgets (${data.budgetsSummary?.length ?? 0})` },
            { id: "transactions", label: `Transactions (${txPage.totalCount})` },
          ] as { id: ReportSectionTab; label: string }[]
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSectionTab(t.id)}
            className={cn(
              "rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer",
              sectionTab === t.id
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: Monthly Cash Flow + Workspace Comparison + Balances */}
      {sectionTab === "overview" && (
        <div className="space-y-4">
          <AdvancedCashFlowChart
            data={data.extendedMonthlyCashFlow}
            workspaceName={selectedCompanyName}
          />

          {/* Historical Monthly Table */}
          <Card>
            <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
              <div>
                <CardTitle>Monthly Cash Flow Statement</CardTitle>
                <CardDescription>
                  12-month settled Money In, Money Out, Net Flow, and prior-year benchmarks
                </CardDescription>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => triggerExportDownload("csv", "monthly")}
              >
                <Download className="h-3.5 w-3.5" />
                CSV
              </Button>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)]/60 text-left text-[11px] text-[var(--muted-foreground)]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Month</th>
                    <th className="px-4 py-2.5 font-medium text-right">Money In</th>
                    <th className="px-4 py-2.5 font-medium text-right">Money Out</th>
                    <th className="px-4 py-2.5 font-medium text-right">Net Flow</th>
                    <th className="px-4 py-2.5 font-medium text-right">Prior Yr In</th>
                    <th className="px-4 py-2.5 font-medium text-right">Prior Yr Out</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)] tabular-nums">
                  {data.extendedMonthlyCashFlow.map((m) => (
                    <tr key={m.monthKey} className="hover:bg-[var(--surface-subtle)]/40">
                      <td className="px-4 py-2.5 font-semibold text-[var(--foreground)]">
                        {m.month}
                      </td>
                      <td className="px-4 py-2.5 text-right text-[var(--money-in-text)]">
                        +{formatCurrency(m.received)}
                      </td>
                      <td className="px-4 py-2.5 text-right text-[var(--money-out-text)]">
                        -{formatCurrency(m.paid)}
                      </td>
                      <td
                        className={cn(
                          "px-4 py-2.5 text-right font-semibold",
                          m.netCashFlow >= 0
                            ? "text-[var(--net-text)]"
                            : "text-[var(--money-out-text)]",
                        )}
                      >
                        {formatCurrency(m.netCashFlow)}
                      </td>
                      <td className="px-4 py-2.5 text-right text-[var(--muted-foreground)]">
                        {formatCurrency(m.prevReceived)}
                      </td>
                      <td className="px-4 py-2.5 text-right text-[var(--muted-foreground)]">
                        {formatCurrency(m.prevPaid)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Workspace Comparison */}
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
                  data.byWorkspace.map((row) => (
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
                  ))
                )}
              </CardContent>
            </Card>

            {/* Outstanding Balances */}
            <Card>
              <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
                <div>
                  <CardTitle>Outstanding Balances</CardTitle>
                  <CardDescription>
                    Open receivables ({receivables.length}) & payables (
                    {payables.length})
                  </CardDescription>
                </div>
                <Link
                  href="/money?tab=receivables"
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  Open Money
                </Link>
              </CardHeader>
              <CardContent className="pt-3 space-y-2.5 max-h-[340px] overflow-y-auto">
                {data.outstandingObligations.length === 0 ? (
                  <p className="py-5 text-center text-xs text-[var(--muted-foreground)]">
                    No open receivables or payables in this scope.
                  </p>
                ) : (
                  data.outstandingObligations.slice(0, 8).map((ob) => {
                    const isRec = ob.direction === "receivable";
                    return (
                      <div
                        key={ob.id}
                        className={cn(
                          "rounded-xl border p-2.5 text-xs space-y-1",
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
                              {ob.dueDate ? ` · Due ${ob.dueDate}` : ""}
                            </div>
                          </div>
                          <Badge variant={getObligationStatusBadgeVariant(ob.status)}>
                            {isRec ? "Receivable" : "Payable"}
                          </Badge>
                        </div>
                        <div className="flex items-center justify-between tabular-nums">
                          <span className="text-[var(--muted-foreground)]">
                            Settled {formatCurrency(ob.settledAmount)} /{" "}
                            {formatCurrency(ob.expectedAmount)}
                          </span>
                          <span className="font-semibold text-[var(--foreground)]">
                            Due: {formatCurrency(ob.remainingAmount)}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/* TAB 2: Category Report with Share Bars & Period Delta */}
      {sectionTab === "categories" && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] bg-[var(--net-bg)]/35 pb-3">
            <div>
              <CardTitle>Category Income & Expense Report</CardTitle>
              <CardDescription>
                Contribution percentages and {data.compareLabel.toLowerCase()} variance ({data.periodLabel})
              </CardDescription>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => triggerExportDownload("csv", "categories")}
            >
              <Download className="h-3.5 w-3.5" />
              Export Categories CSV
            </Button>
          </CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            {data.categoryBreakdown.length === 0 ? (
              <p className="py-8 text-center text-xs text-[var(--muted-foreground)]">
                No settled or pending category entries recorded for {data.periodLabel.toLowerCase()}.
              </p>
            ) : (
              <table className="w-full text-xs">
                <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)]/60 text-left text-[11px] text-[var(--muted-foreground)]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Category</th>
                    <th className="px-4 py-2.5 font-medium text-right">Money In</th>
                    <th className="px-4 py-2.5 font-medium w-[120px]">In Share</th>
                    <th className="px-4 py-2.5 font-medium text-right">Money Out</th>
                    <th className="px-4 py-2.5 font-medium w-[120px]">Out Share</th>
                    <th className="px-4 py-2.5 font-medium text-right">Prior Out</th>
                    <th className="px-4 py-2.5 font-medium text-right">Net</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)] tabular-nums">
                  {data.categoryBreakdown.map((cat) => (
                    <tr key={cat.category} className="hover:bg-[var(--surface-subtle)]/40">
                      <td className="px-4 py-3 font-semibold text-[var(--foreground)]">
                        {cat.category}
                      </td>
                      <td className="px-4 py-3 text-right text-[var(--money-in-text)]">
                        +{formatCurrency(cat.received)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 flex-1 rounded-full bg-[var(--surface-subtle)] overflow-hidden">
                            <div
                              className="h-full bg-[var(--money-in-accent)]"
                              style={{ width: `${Math.min(100, cat.incomeSharePct)}%` }}
                            />
                          </div>
                          <span className="w-10 text-right text-[11px] text-[var(--muted-foreground)]">
                            {cat.incomeSharePct}%
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right text-[var(--money-out-text)]">
                        -{formatCurrency(cat.paid)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 flex-1 rounded-full bg-[var(--surface-subtle)] overflow-hidden">
                            <div
                              className="h-full bg-[var(--money-out-accent)]"
                              style={{ width: `${Math.min(100, cat.expenseSharePct)}%` }}
                            />
                          </div>
                          <span className="w-10 text-right text-[11px] text-[var(--muted-foreground)]">
                            {cat.expenseSharePct}%
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right text-[var(--muted-foreground)]">
                        {formatCurrency(cat.prevPaid)}
                      </td>
                      <td
                        className={cn(
                          "px-4 py-3 text-right font-semibold",
                          cat.net >= 0
                            ? "text-[var(--net-text)]"
                            : "text-[var(--money-out-text)]",
                        )}
                      >
                        {formatCurrency(cat.net)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>
      )}

      {/* TAB 3: People Financial Report & Project Financial Report */}
      {sectionTab === "people_projects" && (
        <div className="space-y-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-[#6E2E4E]" />
                <div>
                  <CardTitle>People Financial Report</CardTitle>
                  <CardDescription>
                    Money received, paid, pending installments, and open obligations per person ({data.periodLabel})
                  </CardDescription>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => triggerExportDownload("csv", "people")}
              >
                <Download className="h-3.5 w-3.5" />
                People CSV
              </Button>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              {data.byPeople.length === 0 ? (
                <p className="py-8 text-center text-xs text-[var(--muted-foreground)]">
                  No person-linked financial activity in {data.periodLabel.toLowerCase()}.
                </p>
              ) : (
                <table className="w-full text-xs">
                  <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)]/60 text-left text-[11px] text-[var(--muted-foreground)]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Person</th>
                      <th className="px-4 py-2.5 font-medium text-right">Received</th>
                      <th className="px-4 py-2.5 font-medium text-right">Paid</th>
                      <th className="px-4 py-2.5 font-medium text-right">Net</th>
                      <th className="px-4 py-2.5 font-medium text-right">Open Receivable</th>
                      <th className="px-4 py-2.5 font-medium text-right">Open Payable</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)] tabular-nums">
                    {data.byPeople.map((p) => (
                      <tr key={p.personId} className="hover:bg-[var(--surface-subtle)]/40">
                        <td className="px-4 py-2.5 font-semibold text-[var(--foreground)]">
                          <Link
                            href={`/people/${p.personId}`}
                            className="hover:underline"
                          >
                            {p.fullName}
                          </Link>
                        </td>
                        <td className="px-4 py-2.5 text-right text-[var(--money-in-text)]">
                          +{formatCurrency(p.received)}
                        </td>
                        <td className="px-4 py-2.5 text-right text-[var(--money-out-text)]">
                          -{formatCurrency(p.paid)}
                        </td>
                        <td
                          className={cn(
                            "px-4 py-2.5 text-right font-semibold",
                            p.netCashFlow >= 0
                              ? "text-[var(--net-text)]"
                              : "text-[var(--money-out-text)]",
                          )}
                        >
                          {formatCurrency(p.netCashFlow)}
                        </td>
                        <td className="px-4 py-2.5 text-right text-[var(--receivable-text)]">
                          {p.openReceivable > 0 ? formatCurrency(p.openReceivable) : "—"}
                        </td>
                        <td className="px-4 py-2.5 text-right text-[var(--payable-text)]">
                          {p.openPayable > 0 ? formatCurrency(p.openPayable) : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
              <div className="flex items-center gap-2">
                <FolderKanban className="h-4 w-4 text-[var(--net-text)]" />
                <div>
                  <CardTitle>Project Financial Report</CardTitle>
                  <CardDescription>
                    Income, expenses, net cash flow, and budget benchmark per project ({data.periodLabel})
                  </CardDescription>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => triggerExportDownload("csv", "projects")}
              >
                <Download className="h-3.5 w-3.5" />
                Projects CSV
              </Button>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              {data.byProjects.length === 0 ? (
                <p className="py-8 text-center text-xs text-[var(--muted-foreground)]">
                  No project-tagged transactions found in {data.periodLabel.toLowerCase()}.
                </p>
              ) : (
                <table className="w-full text-xs">
                  <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)]/60 text-left text-[11px] text-[var(--muted-foreground)]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Project</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 font-medium text-right">Budget</th>
                      <th className="px-4 py-2.5 font-medium text-right">Income</th>
                      <th className="px-4 py-2.5 font-medium text-right">Expenses</th>
                      <th className="px-4 py-2.5 font-medium text-right">Net Flow</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)] tabular-nums">
                    {data.byProjects.map((pr) => (
                      <tr key={pr.projectId} className="hover:bg-[var(--surface-subtle)]/40">
                        <td className="px-4 py-2.5 font-semibold text-[var(--foreground)]">
                          <Link href="/projects" className="hover:underline">
                            {pr.projectName}
                          </Link>
                        </td>
                        <td className="px-4 py-2.5">
                          <Badge variant="neutral" className="text-[10px]">
                            {pr.status.replace("_", " ")}
                          </Badge>
                        </td>
                        <td className="px-4 py-2.5 text-right text-[var(--muted-foreground)]">
                          {pr.budget !== null ? formatCurrency(pr.budget) : "—"}
                        </td>
                        <td className="px-4 py-2.5 text-right text-[var(--money-in-text)]">
                          +{formatCurrency(pr.received)}
                        </td>
                        <td className="px-4 py-2.5 text-right text-[var(--money-out-text)]">
                          -{formatCurrency(pr.paid)}
                        </td>
                        <td
                          className={cn(
                            "px-4 py-2.5 text-right font-semibold",
                            pr.netCashFlow >= 0
                              ? "text-[var(--net-text)]"
                              : "text-[var(--money-out-text)]",
                          )}
                        >
                          {formatCurrency(pr.netCashFlow)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* TAB 3.5: Budget vs Actual Performance & Over-Budget Analysis */}
      {sectionTab === "budgets" && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
            <div>
              <CardTitle>Budget vs Actual Performance</CardTitle>
              <CardDescription>
                Workspace, category, project, and income target tracking ({data.budgetPortfolio?.overBudgetCount ?? 0} over-budget)
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => triggerExportDownload("csv", "budgets")}
              >
                <Download className="h-3.5 w-3.5" />
                Budgets CSV
              </Button>
              <Link
                href="/budgets"
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                Manage Budgets
              </Link>
            </div>
          </CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            {(data.budgetsSummary ?? []).length === 0 ? (
              <p className="py-8 text-center text-xs text-[var(--muted-foreground)]">
                No active or historical budgets match the selected workspace and filters.
              </p>
            ) : (
              <table className="w-full text-xs">
                <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)]/60 text-left text-[11px] text-[var(--muted-foreground)]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Budget</th>
                    <th className="px-4 py-2.5 font-medium">Scope / Target</th>
                    <th className="px-4 py-2.5 font-medium">Period</th>
                    <th className="px-4 py-2.5 font-medium text-right">Allocated</th>
                    <th className="px-4 py-2.5 font-medium text-right">Settled Actual</th>
                    <th className="px-4 py-2.5 font-medium text-right">Remaining / Over</th>
                    <th className="px-4 py-2.5 font-medium text-right">Used %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)] tabular-nums">
                  {(data.budgetsSummary ?? []).map((b) => (
                    <tr key={b.id} className="hover:bg-[var(--surface-subtle)]/40">
                      <td className="px-4 py-2.5 font-semibold text-[var(--foreground)]">
                        <Link href={`/budgets/${b.id}`} className="hover:underline">
                          {b.name}
                        </Link>
                        <div className="text-[10px] font-normal text-[var(--muted-foreground)]">
                          {b.workspaceName} ·{" "}
                          {b.budgetKind === "income_target"
                            ? "Income Target"
                            : "Expense Limit"}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-[var(--muted-foreground)]">
                        {b.category ?? b.projectName ?? "Overall Workspace"}
                      </td>
                      <td className="px-4 py-2.5 text-[var(--muted-foreground)] whitespace-nowrap">
                        {b.startDate} to {b.endDate}
                      </td>
                      <td className="px-4 py-2.5 text-right font-medium">
                        {formatCurrency(b.amount)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-semibold">
                        {formatCurrency(b.actualAmount)}
                      </td>
                      <td
                        className={cn(
                          "px-4 py-2.5 text-right font-semibold",
                          b.overAmount > 0 && b.budgetKind === "expense_limit"
                            ? "text-[var(--money-out-text)]"
                            : "text-[var(--foreground)]",
                        )}
                      >
                        {b.overAmount > 0 && b.budgetKind === "expense_limit"
                          ? `+${formatCurrency(b.overAmount)} over`
                          : formatCurrency(b.remainingAmount)}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <Badge
                          variant={
                            b.budgetKind === "income_target"
                              ? "positive"
                              : b.healthTone === "exceeded"
                                ? "negative"
                                : b.healthTone === "warning"
                                  ? "warning"
                                  : "positive"
                          }
                        >
                          {b.percentUsed}%
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>
      )}

      {/* TAB 4: Server-Paginated, Sortable Transaction Report */}
      {sectionTab === "transactions" && (
        <Card>
          <CardHeader className="border-b border-[var(--border)] pb-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <span>Transaction Report ({txPage.totalCount})</span>
                  {loadingPage && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--muted-foreground)]" />
                  )}
                </CardTitle>
                <CardDescription>
                  Server-filtered, sortable ledger in {data.periodLabel} (excludes Recycle Bin items)
                </CardDescription>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {txPage.totalCount > 0 && (
                  <span className="text-xs text-[var(--muted-foreground)] tabular-nums">
                    Showing {startRow}–{endRow} of {txPage.totalCount}
                  </span>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => triggerExportDownload("csv", "transactions")}
                >
                  <Download className="h-3.5 w-3.5" />
                  Export CSV
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => triggerExportDownload("excel", "transactions")}
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  Export Excel
                </Button>
              </div>
            </div>

            {txPage.filteredSummary && (
              <div className="flex flex-wrap items-center gap-4 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/70 px-3.5 py-2 text-xs tabular-nums">
                <span>
                  Filtered Settled In:{" "}
                  <strong className="text-[var(--money-in-text)]">
                    +{formatCurrency(txPage.filteredSummary.received)}
                  </strong>
                </span>
                <span>
                  Filtered Settled Out:{" "}
                  <strong className="text-[var(--money-out-text)]">
                    -{formatCurrency(txPage.filteredSummary.paid)}
                  </strong>
                </span>
                <span>
                  Net:{" "}
                  <strong className="text-[var(--net-text)]">
                    {formatCurrency(txPage.filteredSummary.netCashFlow)}
                  </strong>
                </span>
                {txPage.filteredSummary.pendingCount > 0 && (
                  <span className="text-[var(--muted-foreground)]">
                    Pending ({txPage.filteredSummary.pendingCount}): +
                    {formatCurrency(txPage.filteredSummary.pendingIn)} / -
                    {formatCurrency(txPage.filteredSummary.pendingOut)}
                  </span>
                )}
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void fetchTransactionPage({
                  page: 1,
                  q: txSearch,
                  direction: directionFilter,
                  personId: personFilter,
                  projectId: projectFilter,
                  category: categoryFilter,
                  method: methodFilter,
                  nextSortBy: sortBy,
                  nextSortDir: sortDir,
                });
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <div className="relative flex-1 min-w-[220px]">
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
            </form>
          </CardHeader>

          <CardContent className="p-0 overflow-x-auto">
            {txPage.items.length === 0 ? (
              <p className="py-8 text-center text-xs text-[var(--muted-foreground)]">
                No transactions match the selected period and filters.
              </p>
            ) : (
              <table className="w-full text-xs">
                <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)]/60 text-left text-[11px] text-[var(--muted-foreground)]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">
                      <button
                        type="button"
                        onClick={() => toggleSort("transaction_date")}
                        className="inline-flex items-center gap-1 hover:text-[var(--foreground)] cursor-pointer"
                      >
                        Date
                        <ArrowDownUp className="h-3 w-3" />
                      </button>
                    </th>
                    <th className="px-4 py-2.5 font-medium">
                      <button
                        type="button"
                        onClick={() => toggleSort("purpose")}
                        className="inline-flex items-center gap-1 hover:text-[var(--foreground)] cursor-pointer"
                      >
                        Purpose / Counterparty
                        <ArrowDownUp className="h-3 w-3" />
                      </button>
                    </th>
                    <th className="px-4 py-2.5 font-medium">
                      <button
                        type="button"
                        onClick={() => toggleSort("category")}
                        className="inline-flex items-center gap-1 hover:text-[var(--foreground)] cursor-pointer"
                      >
                        Category
                        <ArrowDownUp className="h-3 w-3" />
                      </button>
                    </th>
                    <th className="px-4 py-2.5 font-medium">
                      <button
                        type="button"
                        onClick={() => toggleSort("status")}
                        className="inline-flex items-center gap-1 hover:text-[var(--foreground)] cursor-pointer"
                      >
                        Status
                        <ArrowDownUp className="h-3 w-3" />
                      </button>
                    </th>
                    <th className="px-4 py-2.5 font-medium text-right">
                      <button
                        type="button"
                        onClick={() => toggleSort("amount")}
                        className="inline-flex items-center gap-1 hover:text-[var(--foreground)] cursor-pointer"
                      >
                        Amount
                        <ArrowDownUp className="h-3 w-3" />
                      </button>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {txPage.items.map((tx) => (
                    <tr
                      key={tx.id}
                      className="hover:bg-[var(--surface-subtle)]/45 transition-colors"
                    >
                      <td className="px-4 py-2.5 whitespace-nowrap text-[var(--muted-foreground)] tabular-nums">
                        {formatShortDate(tx.transactionDate)}
                      </td>
                      <td className="px-4 py-2.5 min-w-[200px]">
                        <Link
                          href={`/money/${tx.id}`}
                          className="font-semibold text-[var(--foreground)] hover:underline"
                        >
                          {tx.purpose}
                        </Link>
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          {tx.personName ?? tx.workspaceName}
                          {tx.projectName ? ` · ${tx.projectName}` : ""} ·{" "}
                          {tx.paymentMethod.replace("_", " ").toUpperCase()}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-[var(--foreground)]">
                        {tx.category}
                      </td>
                      <td className="px-4 py-2.5">
                        <Badge variant={getTransactionStatusBadgeVariant(tx.status)}>
                          {tx.status.replace("_", " ")}
                        </Badge>
                      </td>
                      <td
                        className={cn(
                          "px-4 py-2.5 text-right font-semibold tabular-nums whitespace-nowrap",
                          tx.direction === "in"
                            ? "text-[var(--money-in-text)]"
                            : "text-[var(--money-out-text)]",
                        )}
                      >
                        {tx.direction === "in" ? "+" : "-"}
                        {formatCurrency(tx.amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {txPage.totalPages > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] px-4 py-3">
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
                        direction: directionFilter,
                        personId: personFilter,
                        projectId: projectFilter,
                        category: categoryFilter,
                        method: methodFilter,
                        nextSortBy: sortBy,
                        nextSortDir: sortDir,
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
                        direction: directionFilter,
                        personId: personFilter,
                        projectId: projectFilter,
                        category: categoryFilter,
                        method: methodFilter,
                        nextSortBy: sortBy,
                        nextSortDir: sortDir,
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
      )}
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
  const variantKey = `${activePreset}|previous_period|${customFrom}|${customTo}|${selectedWorkspaceFilter}|all|all|all|all|all`;
  const cached = useCachedModuleSnapshot<ReportsPageData>(
    "reports",
    variantKey,
  );
  if (!cached) {
    return (
      <InlineRoutePendingState
        title="Reports"
        description="Computing period cash flow totals, comparisons, and ledger breakdown..."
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
