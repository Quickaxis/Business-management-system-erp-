"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  History,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  BackgroundSyncBanner,
  ModuleCacheSync,
  useCachedModuleSnapshot,
} from "@/components/cache/module-cache-bridge";
import { SchemaPendingNotice } from "@/components/feedback/schema-pending-notice";
import {
  EmptyState,
  InlineRoutePendingState,
} from "@/components/feedback/status-states";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { TablePagination } from "@/components/ui/table-pagination";
import { useWorkspace } from "@/context/workspace-context";
import type {
  AuditActionKind,
  AuditModuleKey,
} from "@/lib/audit/audit-log-utils";
import type { PaginatedAuditLogsData } from "@/lib/data/business-queries";
import {
  MODULE_ICON_TONES,
  SELECT_CONTROL_CLASS,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import type { AuditLogItem } from "@/types/workspace";

const MODULE_FILTER_OPTIONS: { value: AuditModuleKey | "all"; label: string }[] = [
  { value: "all", label: "All Modules" },
  { value: "finance", label: "Finance (Money In/Out)" },
  { value: "people", label: "People" },
  { value: "upi", label: "UPI Accounts" },
  { value: "projects", label: "Projects" },
  { value: "workspace", label: "Workspace & Branding" },
  { value: "documents", label: "Documents & Proofs" },
  { value: "leads", label: "Leads" },
  { value: "tasks", label: "Tasks" },
  { value: "reminders", label: "Reminders" },
];

const ACTION_FILTER_OPTIONS: { value: AuditActionKind | "all"; label: string }[] = [
  { value: "all", label: "All Actions" },
  { value: "create", label: "Created" },
  { value: "update", label: "Updated" },
  { value: "delete", label: "Deleted" },
  { value: "restore", label: "Restored" },
];

function getActionBadgeVariant(
  kind: AuditActionKind,
): NonNullable<BadgeProps["variant"]> {
  if (kind === "create") return "positive";
  if (kind === "delete") return "negative";
  if (kind === "restore") return "lavender";
  return "info";
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

function formatMetadataKeyLabel(key: string): string {
  return key.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function AuditLogsManager({
  initialData,
  schemaPending,
  errorMessage,
}: {
  initialData: PaginatedAuditLogsData;
  schemaPending: boolean;
  errorMessage?: string;
}) {
  const router = useRouter();
  const { workspaces, activeWorkspace } = useWorkspace();

  const companyWorkspaces = React.useMemo(
    () => workspaces.filter((w) => w.kind === "company"),
    [workspaces],
  );

  // Filter controls
  const [searchInput, setSearchInput] = React.useState("");
  const [debouncedSearch, setDebouncedSearch] = React.useState("");
  const [moduleFilter, setModuleFilter] = React.useState<AuditModuleKey | "all">(
    "all",
  );
  const [actionFilter, setActionFilter] = React.useState<
    AuditActionKind | "all"
  >("all");
  const [workspaceFilter, setWorkspaceFilter] = React.useState("all");
  const [actorFilter, setActorFilter] = React.useState("all");
  const [fromDate, setFromDate] = React.useState("");
  const [toDate, setToDate] = React.useState("");
  const [page, setPage] = React.useState(1);

  const [expandedIds, setExpandedIds] = React.useState<Set<string>>(
    () => new Set(),
  );

  // Server paginated results when any filter or page differs from default initial SSR state
  const [remoteResult, setRemoteResult] = React.useState<{
    key: string;
    data: PaginatedAuditLogsData;
  } | null>(null);
  const [fetchErrorState, setFetchErrorState] = React.useState<{
    key: string;
    message: string;
  } | null>(null);
  const [refreshTick, setRefreshTick] = React.useState(0);

  React.useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const effectiveWorkspaceFilter =
    activeWorkspace.kind === "consolidated" ? workspaceFilter : "all";

  const hasActiveFilters = Boolean(
    debouncedSearch ||
      moduleFilter !== "all" ||
      actionFilter !== "all" ||
      effectiveWorkspaceFilter !== "all" ||
      actorFilter !== "all" ||
      fromDate ||
      toDate,
  );

  const needsRemoteFetch =
    hasActiveFilters || page > 1 || refreshTick > 0;

  const queryParamsString = React.useMemo(() => {
    const params = new URLSearchParams();
    params.set("page", String(page));
    params.set("pageSize", String(initialData.pageSize || 25));
    if (debouncedSearch) params.set("q", debouncedSearch);
    if (moduleFilter !== "all") params.set("module", moduleFilter);
    if (actionFilter !== "all") params.set("action", actionFilter);
    if (effectiveWorkspaceFilter !== "all") {
      params.set("ws", effectiveWorkspaceFilter);
    }
    if (actorFilter !== "all") params.set("actor", actorFilter);
    if (fromDate) params.set("from", fromDate);
    if (toDate) params.set("to", toDate);
    return `${params.toString()}&r=${refreshTick}`;
  }, [
    page,
    initialData.pageSize,
    debouncedSearch,
    moduleFilter,
    actionFilter,
    effectiveWorkspaceFilter,
    actorFilter,
    fromDate,
    toDate,
    refreshTick,
  ]);

  React.useEffect(() => {
    if (!needsRemoteFetch) {
      return;
    }

    const controller = new AbortController();
    fetch(`/api/audit-logs?${queryParamsString}`, {
      signal: controller.signal,
      cache: "no-store",
      credentials: "same-origin",
    })
      .then(async (res) => {
        const json = (await res.json()) as PaginatedAuditLogsData & {
          error?: string;
        };
        if (!res.ok) {
          throw new Error(json.error ?? "Unable to load audit log entries.");
        }
        if (!controller.signal.aborted) {
          setFetchErrorState(null);
          setRemoteResult({ key: queryParamsString, data: json });
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setFetchErrorState({
          key: queryParamsString,
          message:
            err instanceof Error ? err.message : "Failed to load audit logs.",
        });
      });

    return () => controller.abort();
  }, [needsRemoteFetch, queryParamsString]);

  const loading = Boolean(
    needsRemoteFetch &&
      remoteResult?.key !== queryParamsString &&
      fetchErrorState?.key !== queryParamsString,
  );
  const fetchError =
    needsRemoteFetch && fetchErrorState?.key === queryParamsString
      ? fetchErrorState.message
      : null;

  const activeData =
    needsRemoteFetch && remoteResult ? remoteResult.data : initialData;

  function clearFilters() {
    setSearchInput("");
    setDebouncedSearch("");
    setModuleFilter("all");
    setActionFilter("all");
    setWorkspaceFilter("all");
    setActorFilter("all");
    setFromDate("");
    setToDate("");
    setPage(1);
    setRemoteResult(null);
    setFetchErrorState(null);
  }

  function toggleExpanded(id: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div
            className={cn(
              "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border",
              MODULE_ICON_TONES.activity,
            )}
          >
            <History className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
                Activity & Audit Log
              </h1>
              <Badge variant="neutral">{activeWorkspace.name}</Badge>
              <Badge variant="outline" className="gap-1 text-[10px]">
                <ShieldCheck className="h-3 w-3" />
                Append-Only
              </Badge>
            </div>
            <p className="mt-1 text-xs sm:text-sm text-[var(--muted-foreground)]">
              Tamper-resistant chronological trail of financial, directory, UPI, project, workspace, and document changes.
            </p>
          </div>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={() => {
            if (needsRemoteFetch) {
              setRefreshTick((n) => n + 1);
            } else {
              router.refresh();
            }
          }}
        >
          {loading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
          Refresh
        </Button>
      </div>

      {(schemaPending || errorMessage) && (
        <SchemaPendingNotice
          moduleName="Audit Log"
          schemaPending={schemaPending}
          errorMessage={errorMessage}
          onRetry={() => router.refresh()}
        />
      )}

      {/* Filter Bar */}
      <Card className="p-3.5">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-12">
          <div className="relative lg:col-span-3">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <Input
              value={searchInput}
              onChange={(e) => {
                setSearchInput(e.target.value);
                setPage(1);
              }}
              placeholder="Search entity, action, details..."
              className="pl-8 text-xs"
            />
          </div>

          <div className="lg:col-span-2">
            <select
              aria-label="Filter by module"
              value={moduleFilter}
              onChange={(e) => {
                setModuleFilter(e.target.value as AuditModuleKey | "all");
                setPage(1);
              }}
              className={SELECT_CONTROL_CLASS}
            >
              {MODULE_FILTER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-2">
            <select
              aria-label="Filter by action"
              value={actionFilter}
              onChange={(e) => {
                setActionFilter(e.target.value as AuditActionKind | "all");
                setPage(1);
              }}
              className={SELECT_CONTROL_CLASS}
            >
              {ACTION_FILTER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {activeWorkspace.kind === "consolidated" &&
            companyWorkspaces.length > 1 && (
              <div className="lg:col-span-2">
                <select
                  aria-label="Filter by workspace"
                  value={workspaceFilter}
                  onChange={(e) => {
                    setWorkspaceFilter(e.target.value);
                    setPage(1);
                  }}
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="all">All Companies</option>
                  {companyWorkspaces.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

          {activeData.canFilterByActor &&
            activeData.availableActors.length > 0 && (
              <div className="lg:col-span-2">
                <select
                  aria-label="Filter by user"
                  value={actorFilter}
                  onChange={(e) => {
                    setActorFilter(e.target.value);
                    setPage(1);
                  }}
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="all">All Users</option>
                  {activeData.availableActors.map((actor) => (
                    <option key={actor.userId} value={actor.userId}>
                      {actor.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

          <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-3">
            <Input
              type="date"
              aria-label="From date"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(1);
              }}
              className="w-[130px] text-xs"
            />
            <span className="text-[11px] text-[var(--muted-foreground)]">to</span>
            <Input
              type="date"
              aria-label="To date"
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setPage(1);
              }}
              className="w-[130px] text-xs"
            />
            {hasActiveFilters && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={clearFilters}
                className="h-8 px-2 text-xs"
              >
                <X className="h-3.5 w-3.5" />
                Clear
              </Button>
            )}
          </div>
        </div>

        {activeData.searchCapped && (
          <p className="mt-2 text-[11px] text-[var(--muted-foreground)]">
            Showing search matches within the most recent 250 events matching your selected date/module filters. Narrow the date range or module filter for older logs.
          </p>
        )}
      </Card>

      {fetchError && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-4 py-3 text-xs text-[var(--money-out-text)]">
          <span>{fetchError}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setRefreshTick((n) => n + 1)}
          >
            Retry
          </Button>
        </div>
      )}

      {/* Results */}
      {!fetchError && activeData.items.length === 0 ? (
        <EmptyState
          icon={<History className="h-5 w-5" />}
          title={
            hasActiveFilters
              ? "No audit events match your filters."
              : "No audit events recorded yet."
          }
          description={
            hasActiveFilters
              ? "Adjust your date range, module, action type, or search query to inspect earlier activity."
              : "Workspace creations, transactions, people updates, projects, and settings changes appear here automatically."
          }
          actionLabel={hasActiveFilters ? "Clear Filters" : undefined}
          onAction={hasActiveFilters ? clearFilters : undefined}
        />
      ) : (
        <>
          {/* Desktop Table */}
          <Card className="hidden md:block overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)] text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                  <tr>
                    <th className="px-4 py-3">Date & Time</th>
                    <th className="px-4 py-3">Actor</th>
                    <th className="px-4 py-3">Action</th>
                    <th className="px-4 py-3">Module</th>
                    <th className="px-4 py-3">Entity & Details</th>
                    <th className="px-4 py-3">Workspace</th>
                    <th className="px-4 py-3 text-right">Inspect</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {activeData.items.map((item) => {
                    const isExpanded = expandedIds.has(item.id);
                    return (
                      <React.Fragment key={item.id}>
                        <tr className="transition-colors hover:bg-[var(--surface-subtle)]/65">
                          <td className="px-4 py-3 whitespace-nowrap tabular-nums text-[var(--muted-foreground)]">
                            {formatDateTime(item.createdAt)}
                          </td>
                          <td className="px-4 py-3 font-medium text-[var(--foreground)] whitespace-nowrap">
                            {item.actorDisplayName}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <Badge variant={getActionBadgeVariant(item.actionKind)}>
                              {item.actionLabel}
                            </Badge>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap text-[var(--muted-foreground)]">
                            {item.moduleLabel}
                          </td>
                          <td className="px-4 py-3 min-w-[220px] max-w-[380px]">
                            <div className="flex items-center gap-1.5">
                              {item.href ? (
                                <Link
                                  href={item.href}
                                  className="inline-flex items-center gap-1 truncate font-semibold text-[var(--foreground)] hover:text-[var(--net-text)] hover:underline"
                                >
                                  <span className="truncate">
                                    {item.entityName || item.actionLabel}
                                  </span>
                                  <ExternalLink className="h-3 w-3 shrink-0 text-[var(--muted-foreground)]" />
                                </Link>
                              ) : (
                                <span className="truncate font-semibold text-[var(--foreground)]">
                                  {item.entityName || item.actionLabel}
                                </span>
                              )}
                              {item.changes.length > 0 && (
                                <span className="shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted-foreground)]">
                                  {item.changes.length}{" "}
                                  {item.changes.length === 1 ? "change" : "changes"}
                                </span>
                              )}
                            </div>
                            <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                              {item.summary}
                            </div>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap text-[var(--muted-foreground)]">
                            {item.workspaceName ?? "Deleted Workspace"}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              onClick={() => toggleExpanded(item.id)}
                              className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] font-medium text-[var(--foreground)] hover:bg-[var(--surface-subtle)] cursor-pointer"
                            >
                              {isExpanded ? (
                                <>
                                  Hide
                                  <ChevronUp className="h-3 w-3" />
                                </>
                              ) : (
                                <>
                                  Details
                                  <ChevronDown className="h-3 w-3" />
                                </>
                              )}
                            </button>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-[var(--surface-subtle)]/55">
                            <td colSpan={7} className="px-4 py-3">
                              <ExpandedAuditDetails item={item} />
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>

          {/* Mobile Feed Cards */}
          <div className="space-y-2.5 md:hidden">
            {activeData.items.map((item) => {
              const isExpanded = expandedIds.has(item.id);
              return (
                <Card key={item.id} className="p-3.5 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={getActionBadgeVariant(item.actionKind)}>
                        {item.actionLabel}
                      </Badge>
                      <Badge variant="outline" className="text-[10px]">
                        {item.moduleLabel}
                      </Badge>
                    </div>
                    <span className="shrink-0 text-[10px] text-[var(--muted-foreground)] tabular-nums">
                      {formatDateTime(item.createdAt)}
                    </span>
                  </div>

                  <div>
                    {item.href ? (
                      <Link
                        href={item.href}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--foreground)] hover:underline"
                      >
                        <span>{item.entityName || item.actionLabel}</span>
                        <ExternalLink className="h-3 w-3 text-[var(--muted-foreground)]" />
                      </Link>
                    ) : (
                      <div className="text-xs font-semibold text-[var(--foreground)]">
                        {item.entityName || item.actionLabel}
                      </div>
                    )}
                    <p className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                      {item.summary}
                    </p>
                  </div>

                  <div className="flex items-center justify-between border-t border-[var(--border)] pt-2 text-[11px] text-[var(--muted-foreground)]">
                    <span>
                      {item.actorDisplayName} ·{" "}
                      {item.workspaceName ?? "Deleted Workspace"}
                    </span>
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      onClick={() => toggleExpanded(item.id)}
                      className="inline-flex items-center gap-1 font-medium text-[var(--foreground)] cursor-pointer"
                    >
                      {isExpanded ? "Hide details" : "View details"}
                      {isExpanded ? (
                        <ChevronUp className="h-3 w-3" />
                      ) : (
                        <ChevronDown className="h-3 w-3" />
                      )}
                    </button>
                  </div>

                  {isExpanded && (
                    <div className="pt-1">
                      <ExpandedAuditDetails item={item} />
                    </div>
                  )}
                </Card>
              );
            })}
          </div>

          <TablePagination
            page={activeData.page}
            totalPages={activeData.totalPages}
            totalItems={activeData.totalCount}
            pageSize={activeData.pageSize}
            onPageChange={setPage}
            loading={loading}
            label="audit events"
          />
        </>
      )}
    </div>
  );
}

function ExpandedAuditDetails({ item }: { item: AuditLogItem }) {
  const safeEntries = Object.entries(item.metadata).filter(
    ([, v]) => v !== null && v !== undefined && String(v).trim() !== "",
  );

  return (
    <div className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-xs">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--muted-foreground)]">
        <span>
          <strong className="font-medium text-[var(--foreground)]">Event ID:</strong>{" "}
          <span className="font-mono">{item.id}</span>
        </span>
        {item.entityId && (
          <span>
            <strong className="font-medium text-[var(--foreground)]">Entity ID:</strong>{" "}
            <span className="font-mono">{item.entityId}</span>
          </span>
        )}
        <span>
          <strong className="font-medium text-[var(--foreground)]">Action Key:</strong>{" "}
          <span className="font-mono">{item.action}</span>
        </span>
        {item.source && (
          <span>
            <strong className="font-medium text-[var(--foreground)]">Source:</strong>{" "}
            {item.source}
          </span>
        )}
      </div>

      {item.changes.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
          <table className="w-full text-left text-[11px]">
            <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)] text-[10px] uppercase tracking-wider text-[var(--muted-foreground)]">
              <tr>
                <th className="px-3 py-1.5">Changed Field</th>
                <th className="px-3 py-1.5">Previous Value</th>
                <th className="px-3 py-1.5">New Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {item.changes.map((c) => (
                <tr key={c.field}>
                  <td className="px-3 py-1.5 font-medium text-[var(--foreground)]">
                    {c.label}
                  </td>
                  <td className="px-3 py-1.5 text-[var(--muted-foreground)]">
                    {c.previous ?? "—"}
                  </td>
                  <td className="px-3 py-1.5 font-medium text-[var(--foreground)]">
                    {c.next ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {safeEntries.length > 0 && (
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3 text-[11px]">
          {safeEntries.map(([k, v]) => (
            <div
              key={k}
              className="rounded-lg bg-[var(--surface-subtle)] px-2.5 py-1.5"
            >
              <span className="text-[var(--muted-foreground)]">
                {formatMetadataKeyLabel(k)}:{" "}
              </span>
              <span className="font-medium text-[var(--foreground)] break-all">
                {String(v)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ActivityCacheSync({
  data,
  schemaPending,
  errorMessage,
}: {
  data: PaginatedAuditLogsData;
  schemaPending: boolean;
  errorMessage?: string;
}) {
  return (
    <ModuleCacheSync
      moduleKey="activity"
      data={data}
      schemaPending={schemaPending}
      errorMessage={errorMessage}
    />
  );
}

export function ActivityCachedFallback() {
  const cached = useCachedModuleSnapshot<PaginatedAuditLogsData>("activity");
  if (!cached) {
    return (
      <InlineRoutePendingState
        title="Activity & Audit Log"
        description="Loading chronological workspace activity..."
      />
    );
  }
  return (
    <>
      <BackgroundSyncBanner />
      <AuditLogsManager
        initialData={cached.data}
        schemaPending={cached.schemaPending}
      />
    </>
  );
}
