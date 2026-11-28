"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  History,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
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
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { TablePagination } from "@/components/ui/table-pagination";
import { useWorkspace } from "@/context/workspace-context";
import {
  permanentlyDeleteRecycledItemAction,
  restoreRecycledItemAction,
} from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import type { PaginatedRecycleBinData } from "@/lib/data/business-queries";
import { formatCurrency } from "@/lib/format";
import type {
  RecycleBinItem,
  RecycleBinModuleFilter,
  RecycleBinSortOrder,
} from "@/lib/recycle-bin/recycle-bin-utils";
import {
  MODULE_ICON_TONES,
  SELECT_CONTROL_CLASS,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";

const MODULE_OPTIONS: { value: RecycleBinModuleFilter; label: string }[] = [
  { value: "all", label: "All Deleted Items" },
  { value: "money_in", label: "Money In" },
  { value: "money_out", label: "Money Out" },
  { value: "documents", label: "Documents & Proofs" },
];

const SORT_OPTIONS: { value: RecycleBinSortOrder; label: string }[] = [
  { value: "newest", label: "Newest Deleted" },
  { value: "oldest", label: "Oldest Deleted" },
];

function getModuleBadgeVariant(
  moduleKey: RecycleBinItem["moduleKey"],
): NonNullable<BadgeProps["variant"]> {
  if (moduleKey === "money_in") return "positive";
  if (moduleKey === "money_out") return "negative";
  return "warning";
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

export function RecycleBinManager({
  initialData,
  schemaPending,
  errorMessage,
}: {
  initialData: PaginatedRecycleBinData;
  schemaPending: boolean;
  errorMessage?: string;
}) {
  const router = useRouter();
  const { workspaces, activeWorkspace } = useWorkspace();

  const companyWorkspaces = React.useMemo(
    () => workspaces.filter((w) => w.kind === "company"),
    [workspaces],
  );

  // Filters & Pagination
  const [searchInput, setSearchInput] = React.useState("");
  const [debouncedSearch, setDebouncedSearch] = React.useState("");
  const [moduleFilter, setModuleFilter] =
    React.useState<RecycleBinModuleFilter>("all");
  const [workspaceFilter, setWorkspaceFilter] = React.useState("all");
  const [sortOrder, setSortOrder] =
    React.useState<RecycleBinSortOrder>("newest");
  const [page, setPage] = React.useState(1);

  const [remoteResult, setRemoteResult] = React.useState<{
    key: string;
    data: PaginatedRecycleBinData;
  } | null>(null);
  const [fetchErrorState, setFetchErrorState] = React.useState<{
    key: string;
    message: string;
  } | null>(null);
  const [refreshTick, setRefreshTick] = React.useState(0);

  // Action feedback & modals
  const [busyItemKey, setBusyItemKey] = React.useState<string | null>(null);
  const [confirmPurgeItem, setConfirmPurgeItem] =
    React.useState<RecycleBinItem | null>(null);
  const [actionBanner, setActionBanner] = React.useState<{
    type: "success" | "error";
    text: string;
    href?: string | null;
  } | null>(null);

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
      effectiveWorkspaceFilter !== "all" ||
      sortOrder !== "newest",
  );

  const needsRemoteFetch =
    hasActiveFilters || page > 1 || refreshTick > 0;

  const queryParamsString = React.useMemo(() => {
    const params = new URLSearchParams();
    params.set("page", String(page));
    params.set("pageSize", String(initialData.pageSize || 25));
    params.set("sort", sortOrder);
    if (debouncedSearch) params.set("q", debouncedSearch);
    if (moduleFilter !== "all") params.set("module", moduleFilter);
    if (effectiveWorkspaceFilter !== "all") {
      params.set("ws", effectiveWorkspaceFilter);
    }
    return `${params.toString()}&r=${refreshTick}`;
  }, [
    page,
    initialData.pageSize,
    sortOrder,
    debouncedSearch,
    moduleFilter,
    effectiveWorkspaceFilter,
    refreshTick,
  ]);

  React.useEffect(() => {
    if (!needsRemoteFetch) return;
    const controller = new AbortController();

    fetch(`/api/recycle-bin?${queryParamsString}`, {
      signal: controller.signal,
      cache: "no-store",
      credentials: "same-origin",
    })
      .then(async (res) => {
        const json = (await res.json()) as PaginatedRecycleBinData & {
          error?: string;
        };
        if (!res.ok) {
          throw new Error(json.error ?? "Unable to load Recycle Bin items.");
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
            err instanceof Error
              ? err.message
              : "Failed to load Recycle Bin items.",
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
    setWorkspaceFilter("all");
    setSortOrder("newest");
    setPage(1);
    setRemoteResult(null);
    setFetchErrorState(null);
  }

  async function handleRestore(item: RecycleBinItem) {
    const key = `${item.entityType}:${item.id}`;
    if (busyItemKey) return;
    setBusyItemKey(key);
    setActionBanner(null);

    const res = await restoreRecycledItemAction({
      entityType: item.entityType,
      id: item.id,
      workspaceId: item.workspaceId,
    });
    setBusyItemKey(null);

    if (res.status === "error") {
      setActionBanner({
        type: "error",
        text: res.message ?? "Unable to restore record.",
      });
      return;
    }

    invalidateModulesForDomain(
      item.entityType === "transaction" ? "transaction" : "document",
    );
    window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
    setActionBanner({
      type: "success",
      text: res.message ?? `Restored "${item.title}".`,
      href: res.data?.href ?? null,
    });
    setRefreshTick((n) => n + 1);
    router.refresh();
  }

  async function handleConfirmPermanentDelete() {
    if (!confirmPurgeItem || busyItemKey) return;
    const item = confirmPurgeItem;
    const key = `${item.entityType}:${item.id}`;
    setBusyItemKey(key);
    setActionBanner(null);

    const res = await permanentlyDeleteRecycledItemAction({
      entityType: item.entityType,
      id: item.id,
      workspaceId: item.workspaceId,
    });
    setBusyItemKey(null);
    setConfirmPurgeItem(null);

    if (res.status === "error") {
      setActionBanner({
        type: "error",
        text: res.message ?? "Unable to permanently delete record.",
      });
      return;
    }

    invalidateModulesForDomain(
      item.entityType === "transaction" ? "transaction" : "document",
    );
    window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
    setActionBanner({
      type: "success",
      text: res.message ?? `Permanently deleted "${item.title}".`,
    });
    setRefreshTick((n) => n + 1);
    router.refresh();
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div
            className={cn(
              "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border",
              MODULE_ICON_TONES.recycleBin,
            )}
          >
            <Trash2 className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
                Recycle Bin
              </h1>
              <Badge variant="neutral">{activeWorkspace.name}</Badge>
              <Badge variant="outline" className="text-[10px]">
                {activeData.totalCount}{" "}
                {activeData.totalCount === 1 ? "item" : "items"}
              </Badge>
            </div>
            <p className="mt-1 text-xs sm:text-sm text-[var(--muted-foreground)]">
              Safely recover deleted transactions and attachments, or permanently purge records when permitted. Soft-deleted records never affect active totals.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Link
            href="/activity"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <History className="h-3.5 w-3.5" />
            Audit Log
          </Link>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => setRefreshTick((n) => n + 1)}
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Refresh
          </Button>
        </div>
      </div>

      {(schemaPending || errorMessage) && (
        <SchemaPendingNotice
          moduleName="Recycle Bin"
          schemaPending={schemaPending}
          errorMessage={errorMessage}
          onRetry={() => router.refresh()}
        />
      )}

      {actionBanner && (
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-4 py-2.5 text-xs",
            actionBanner.type === "error"
              ? "border-[var(--money-out-border)] bg-[var(--money-out-bg)] text-[var(--money-out-text)]"
              : "border-[var(--money-in-border)] bg-[var(--money-in-bg)] text-[var(--money-in-text)]",
          )}
        >
          <span>{actionBanner.text}</span>
          <div className="flex items-center gap-2">
            {actionBanner.href && (
              <Link
                href={actionBanner.href}
                className="font-semibold underline"
              >
                Open Restored Record →
              </Link>
            )}
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => setActionBanner(null)}
              className="rounded p-0.5 hover:bg-black/5 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Filter Bar */}
      <Card className="p-3.5">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-12">
          <div className="relative lg:col-span-4">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <Input
              value={searchInput}
              onChange={(e) => {
                setSearchInput(e.target.value);
                setPage(1);
              }}
              placeholder="Search deleted purpose, file, person, category..."
              className="pl-8 text-xs"
            />
          </div>

          <div className="lg:col-span-3">
            <select
              aria-label="Filter by module"
              value={moduleFilter}
              onChange={(e) => {
                setModuleFilter(e.target.value as RecycleBinModuleFilter);
                setPage(1);
              }}
              className={SELECT_CONTROL_CLASS}
            >
              {MODULE_OPTIONS.map((opt) => (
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

          <div className="lg:col-span-2">
            <select
              aria-label="Sort deleted items"
              value={sortOrder}
              onChange={(e) => {
                setSortOrder(e.target.value as RecycleBinSortOrder);
                setPage(1);
              }}
              className={SELECT_CONTROL_CLASS}
            >
              {SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {hasActiveFilters && (
            <div className="flex items-center lg:col-span-1">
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
            </div>
          )}
        </div>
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
      {!schemaPending &&
      !errorMessage &&
      !fetchError &&
      activeData.items.length === 0 ? (
        <EmptyState
          icon={<Trash2 className="h-5 w-5" />}
          title={
            hasActiveFilters
              ? "No deleted items match your filters."
              : "Recycle Bin is empty."
          }
          description={
            hasActiveFilters
              ? "Clear or adjust filters to inspect other soft-deleted items."
              : "Deleted Money In, Money Out transactions and payment proof attachments appear here for recovery."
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
                    <th className="px-4 py-3">Module</th>
                    <th className="px-4 py-3">Record</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                    <th className="px-4 py-3">Workspace</th>
                    <th className="px-4 py-3">Deleted On</th>
                    <th className="px-4 py-3">Deleted By</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {activeData.items.map((item) => {
                    const rowKey = `${item.entityType}:${item.id}`;
                    const isBusy = busyItemKey === rowKey;

                    return (
                      <tr
                        key={rowKey}
                        className="transition-colors hover:bg-[var(--surface-subtle)]/65"
                      >
                        <td className="px-4 py-3 whitespace-nowrap">
                          <Badge variant={getModuleBadgeVariant(item.moduleKey)}>
                            {item.moduleLabel}
                          </Badge>
                        </td>
                        <td className="px-4 py-3 min-w-[200px] max-w-[340px]">
                          <div className="truncate font-semibold text-[var(--foreground)]">
                            {item.title}
                          </div>
                          {item.subtitle && (
                            <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                              {item.subtitle}
                            </div>
                          )}
                          {!item.canPermanentlyDelete &&
                            item.deleteRestrictionReason && (
                              <div className="mt-1 flex items-start gap-1 text-[10px] text-[var(--muted-foreground)]">
                                <Lock className="mt-0.5 h-3 w-3 shrink-0" />
                                <span>{item.deleteRestrictionReason}</span>
                              </div>
                            )}
                        </td>
                        <td
                          className={cn(
                            "px-4 py-3 text-right font-semibold tabular-nums whitespace-nowrap",
                            item.moduleKey === "money_in"
                              ? "text-[var(--money-in-text)]"
                              : item.moduleKey === "money_out"
                                ? "text-[var(--money-out-text)]"
                                : "text-[var(--muted-foreground)]",
                          )}
                        >
                          {item.amount !== null
                            ? `${item.moduleKey === "money_in" ? "+" : "-"}${formatCurrency(item.amount)}`
                            : "—"}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-[var(--muted-foreground)]">
                          {item.workspaceName}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap tabular-nums text-[var(--muted-foreground)]">
                          {formatDateTime(item.deletedAt)}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-[var(--muted-foreground)]">
                          {item.deletedByName}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={!item.canRestore || Boolean(busyItemKey)}
                              onClick={() => handleRestore(item)}
                              className="h-7 px-2.5 text-[11px]"
                            >
                              {isBusy ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <RotateCcw className="h-3 w-3" />
                              )}
                              Restore
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="danger"
                              disabled={
                                !item.canPermanentlyDelete ||
                                Boolean(busyItemKey)
                              }
                              title={
                                item.deleteRestrictionReason ??
                                "Permanently delete this record"
                              }
                              onClick={() => setConfirmPurgeItem(item)}
                              className="h-7 px-2.5 text-[11px]"
                            >
                              <Trash2 className="h-3 w-3" />
                              Delete Forever
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>

          {/* Mobile Cards */}
          <div className="space-y-2.5 md:hidden">
            {activeData.items.map((item) => {
              const rowKey = `${item.entityType}:${item.id}`;
              const isBusy = busyItemKey === rowKey;

              return (
                <Card key={rowKey} className="p-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <Badge variant={getModuleBadgeVariant(item.moduleKey)}>
                        {item.moduleLabel}
                      </Badge>
                      <div className="mt-1.5 truncate text-sm font-semibold text-[var(--foreground)]">
                        {item.title}
                      </div>
                      {item.subtitle && (
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          {item.subtitle}
                        </div>
                      )}
                    </div>
                    {item.amount !== null && (
                      <span
                        className={cn(
                          "shrink-0 text-sm font-semibold tabular-nums",
                          item.moduleKey === "money_in"
                            ? "text-[var(--money-in-text)]"
                            : "text-[var(--money-out-text)]",
                        )}
                      >
                        {item.moduleKey === "money_in" ? "+" : "-"}
                        {formatCurrency(item.amount)}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-[var(--muted-foreground)] border-t border-[var(--border)] pt-2">
                    <span>{item.workspaceName}</span>
                    <span>
                      {formatDateTime(item.deletedAt)} · {item.deletedByName}
                    </span>
                  </div>

                  {!item.canPermanentlyDelete &&
                    item.deleteRestrictionReason && (
                      <div className="flex items-start gap-1.5 rounded-lg bg-[var(--surface-subtle)] p-2 text-[11px] text-[var(--muted-foreground)]">
                        <Lock className="mt-0.5 h-3 w-3 shrink-0" />
                        <span>{item.deleteRestrictionReason}</span>
                      </div>
                    )}

                  <div className="flex items-center justify-end gap-2 pt-0.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={!item.canRestore || Boolean(busyItemKey)}
                      onClick={() => handleRestore(item)}
                      className="flex-1"
                    >
                      {isBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RotateCcw className="h-3.5 w-3.5" />
                      )}
                      Restore
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="danger"
                      disabled={
                        !item.canPermanentlyDelete || Boolean(busyItemKey)
                      }
                      onClick={() => setConfirmPurgeItem(item)}
                      className="flex-1"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete Forever
                    </Button>
                  </div>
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
            label="recycled items"
          />
        </>
      )}

      {/* Explicit Permanent Deletion Confirmation Dialog */}
      <Dialog
        open={Boolean(confirmPurgeItem)}
        onOpenChange={(open) => {
          if (!open && !busyItemKey) setConfirmPurgeItem(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader className="border-b border-[var(--border)] pb-3">
            <DialogTitle className="flex items-center gap-2 text-[var(--money-out-text)]">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              Permanently Delete Record?
            </DialogTitle>
            <DialogDescription>
              This action is irreversible and removes the record permanently from the database
              {confirmPurgeItem?.entityType === "document_metadata"
                ? " and Cloudflare R2 file storage"
                : ""}
              . An audit trail event will still be preserved.
            </DialogDescription>
          </DialogHeader>

          {confirmPurgeItem && (
            <div className="space-y-4 p-5 pt-4 text-xs">
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3 space-y-1">
                <div className="font-semibold text-[var(--foreground)]">
                  {confirmPurgeItem.title}
                </div>
                <div className="text-[var(--muted-foreground)]">
                  {confirmPurgeItem.moduleLabel} · {confirmPurgeItem.workspaceName}
                  {confirmPurgeItem.amount !== null
                    ? ` · ${formatCurrency(confirmPurgeItem.amount)}`
                    : ""}
                </div>
              </div>

              <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={Boolean(busyItemKey)}
                  onClick={() => setConfirmPurgeItem(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  disabled={Boolean(busyItemKey)}
                  onClick={handleConfirmPermanentDelete}
                >
                  {busyItemKey && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  Permanently Delete
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function RecycleBinCacheSync({
  data,
  schemaPending,
  errorMessage,
}: {
  data: PaginatedRecycleBinData;
  schemaPending: boolean;
  errorMessage?: string;
}) {
  return (
    <ModuleCacheSync
      moduleKey="recycleBin"
      data={data}
      schemaPending={schemaPending}
      errorMessage={errorMessage}
    />
  );
}

export function RecycleBinCachedFallback() {
  const cached = useCachedModuleSnapshot<PaginatedRecycleBinData>("recycleBin");
  if (!cached) {
    return (
      <InlineRoutePendingState
        title="Recycle Bin"
        description="Loading soft-deleted items and recovery options..."
      />
    );
  }
  return (
    <>
      <BackgroundSyncBanner />
      <RecycleBinManager
        initialData={cached.data}
        schemaPending={cached.schemaPending}
      />
    </>
  );
}
