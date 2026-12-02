"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  FileText,
  IndianRupee,
  Loader2,
  Plus,
  Repeat,
  Search,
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { TablePagination } from "@/components/ui/table-pagination";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspace } from "@/context/workspace-context";
import { WorkspaceDestinationField } from "@/components/workspace/workspace-destination-field";
import { createObligationAction } from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import type { MoneyLedgerSummary } from "@/lib/data/business-queries";
import { formatCurrency } from "@/lib/format";
import {
  getObligationStatusBadgeVariant,
  getTransactionStatusBadgeVariant,
  SELECT_CONTROL_CLASS,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import {
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
} from "@/lib/validation/business-constants";

const RecordTransactionModal = dynamic(
  () =>
    import("@/components/money/record-transaction-modal").then(
      (mod) => mod.RecordTransactionModal,
    ),
  { ssr: false },
);

const PaymentVoucherDialog = dynamic(
  () =>
    import("@/components/money/payment-voucher-dialog").then(
      (mod) => mod.PaymentVoucherDialog,
    ),
  { ssr: false },
);

const MONEY_PAGE_SIZE = 25;
import type {
  ObligationRecord,
  PersonUpiRecord,
  TransactionRecord,
  WorkspaceCustomCategory,
} from "@/types/workspace";

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(d);
}

export function MoneyManager({
  transactions,
  totalTransactionsCount,
  obligations,
  people,
  projects,
  customCategoriesByWorkspace = {},
  summary,
  schemaPending,
  errorMessage,
  initialTab = "overview",
}: {
  transactions: TransactionRecord[];
  totalTransactionsCount?: number;
  obligations: ObligationRecord[];
  people: {
    id: string;
    workspaceId: string;
    fullName: string;
    mobile: string | null;
    associatedWorkspaceIds: string[];
  }[];
  projects: { id: string; workspaceId: string; name: string }[];
  upiAccounts?: PersonUpiRecord[];
  customCategoriesByWorkspace?: Record<string, WorkspaceCustomCategory[]>;
  summary: MoneyLedgerSummary;
  schemaPending: boolean;
  errorMessage?: string;
  initialTab?: string;
}) {
  const router = useRouter();
  const {
    workspaces,
    activeWorkspace,
    scopedWorkspaceIds,
    isSupportMode,
    r2Configured,
  } = useWorkspace();
  const personalWorkspace = workspaces.find((workspace) => workspace.kind === "personal");
  const defaultSourceWorkspace = isSupportMode
    ? activeWorkspace
    : personalWorkspace ?? workspaces.find((workspace) => workspace.kind === "company");
  const sourceLabel = (workspaceName?: string | null) =>
    !workspaceName || workspaceName === personalWorkspace?.name
      ? "General"
      : workspaceName;
  const showSourceFilter = scopedWorkspaceIds.length > 1;

  const [optimisticTransactions, setOptimisticTransactions] = React.useState<
    TransactionRecord[]
  >([]);
  const localTransactions = React.useMemo(() => {
    const scopeSet = new Set(scopedWorkspaceIds);
    const existingIds = new Set(transactions.map((t) => t.id));
    return [
      ...optimisticTransactions.filter(
        (t) => !existingIds.has(t.id) && scopeSet.has(t.workspaceId),
      ),
      ...transactions,
    ];
  }, [transactions, optimisticTransactions, scopedWorkspaceIds]);

  const localObligations = React.useMemo(
    () =>
      obligations.map((obligation) => ({
        ...obligation,
        workspaceName:
          obligation.workspaceName === personalWorkspace?.name
            ? "General"
            : obligation.workspaceName,
      })),
    [obligations, personalWorkspace?.name],
  );

  const [optimisticCategories, setOptimisticCategories] = React.useState<
    WorkspaceCustomCategory[]
  >([]);
  const localCategoriesMap = React.useMemo(() => {
    const merged: Record<string, WorkspaceCustomCategory[]> = {
      ...customCategoriesByWorkspace,
    };
    for (const cat of optimisticCategories) {
      const existing = merged[cat.workspaceId] ?? [];
      if (!existing.some((c) => c.id === cat.id)) {
        merged[cat.workspaceId] = [cat, ...existing];
      }
    }
    return merged;
  }, [customCategoriesByWorkspace, optimisticCategories]);

  React.useEffect(() => {
    function handleMutated(event: Event) {
      event.preventDefault();
      router.refresh();
    }
    window.addEventListener("business-os:record-mutated", handleMutated);
    return () => {
      window.removeEventListener("business-os:record-mutated", handleMutated);
    };
  }, [router]);

  const [tab, setTab] = React.useState(
    initialTab === "all" ? "transactions" : initialTab,
  );
  const [search, setSearch] = React.useState("");
  const deferredSearch = React.useDeferredValue(search);
  const [workspaceFilter, setWorkspaceFilter] = React.useState("all");
  const [methodFilter, setMethodFilter] = React.useState("all");
  const [statusFilter, setStatusFilter] = React.useState("all");
  const [pageState, setPageState] = React.useState({ key: "", page: 1 });
  const hasMoreOnServer = (totalTransactionsCount ?? transactions.length) > transactions.length;
  const [serverPageData, setServerPageData] = React.useState<{
    requestKey: string;
    items: TransactionRecord[];
    totalCount: number;
    page: number;
    totalPages: number;
  } | null>(null);
  const [loadingServerKey, setLoadingServerKey] = React.useState<string | null>(null);

  // Record Money In / Out modal
  const [txModalOpen, setTxModalOpen] = React.useState(false);
  const [direction, setDirection] = React.useState<"in" | "out">("out");
  const [prefillObligation, setPrefillObligation] =
    React.useState<ObligationRecord | null>(null);
  const [recentOutTx, setRecentOutTx] =
    React.useState<TransactionRecord | null>(null);
  const [voucherTx, setVoucherTx] = React.useState<TransactionRecord | null>(
    null,
  );

  // Create Obligation modal
  const [obModalOpen, setObModalOpen] = React.useState(false);
  const [obDirection, setObDirection] = React.useState<
    "receivable" | "payable"
  >("receivable");
  const [obWorkspaceId, setObWorkspaceId] = React.useState("");
  const [obPersonId, setObPersonId] = React.useState("");
  const [obTitle, setObTitle] = React.useState("");
  const [obAmount, setObAmount] = React.useState("");
  const [obDueDate, setObDueDate] = React.useState("");
  const [obNotes, setObNotes] = React.useState("");
  const [savingOb, setSavingOb] = React.useState(false);
  const [obError, setObError] = React.useState<string | null>(null);

  function openTxModal(
    dir: "in" | "out",
    obligation?: ObligationRecord,
  ) {
    setDirection(dir);
    setPrefillObligation(obligation ?? null);
    setTxModalOpen(true);
  }

  function openObModal(dir: "receivable" | "payable") {
    setObDirection(dir);
    setObWorkspaceId(defaultSourceWorkspace?.id ?? "");
    setObPersonId("");
    setObTitle("");
    setObAmount("");
    setObDueDate("");
    setObNotes("");
    setObError(null);
    setObModalOpen(true);
  }

  async function handleSaveObligation(e: React.FormEvent) {
    e.preventDefault();
    if (!obWorkspaceId) {
      setObError("Choose a source to continue.");
      return;
    }

    setSavingOb(true);
    setObError(null);

    const res = await createObligationAction({
      workspaceId: obWorkspaceId,
      direction: obDirection,
      title: obTitle,
      expectedAmount: Number(obAmount),
      dueDate: obDueDate,
      personId: obPersonId,
      notes: obNotes,
    });

    setSavingOb(false);
    if (res.status === "error") {
      setObError(res.message ?? "Unable to save obligation.");
      return;
    }

    setObModalOpen(false);
    invalidateModulesForDomain("obligation");
  }

  const obWorkspacePeople = React.useMemo(
    () =>
      obWorkspaceId
        ? people.filter(
            (p) =>
              p.workspaceId === obWorkspaceId ||
              p.associatedWorkspaceIds.includes(obWorkspaceId),
          )
        : [],
    [people, obWorkspaceId],
  );

  const totalIn = summary.actualIn;
  const totalOut = summary.actualOut;
  const netCashFlow = summary.netCashFlow;

  const filteredTx = React.useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return localTransactions.filter((tx) => {
      if (tab === "money_in" && tx.direction !== "in") return false;
      if (tab === "money_out" && tx.direction !== "out") return false;
      if (
        workspaceFilter !== "all" &&
        tx.workspaceId !== workspaceFilter
      ) {
        return false;
      }
      if (methodFilter !== "all" && tx.paymentMethod !== methodFilter)
        return false;
      if (statusFilter !== "all" && tx.status !== statusFilter) return false;
      if (!q) return true;
      return (
        tx.purpose.toLowerCase().includes(q) ||
        (tx.personName ?? "").toLowerCase().includes(q) ||
        (tx.referenceNumber ?? "").toLowerCase().includes(q) ||
        tx.category.toLowerCase().includes(q)
      );
    });
  }, [
    localTransactions,
    tab,
    workspaceFilter,
    activeWorkspace.kind,
    methodFilter,
    statusFilter,
    deferredSearch,
  ]);

  const hasActiveTxFilters =
    tab === "money_in" ||
    tab === "money_out" ||
    workspaceFilter !== "all" ||
    methodFilter !== "all" ||
    statusFilter !== "all" ||
    search.trim().length > 0;

  const txFilterKey = `${tab}|${workspaceFilter}|${methodFilter}|${statusFilter}|${search}|${activeWorkspace.id}`;
  const page = pageState.key === txFilterKey ? pageState.page : 1;
  const setPage = (nextPage: number) =>
    setPageState({ key: txFilterKey, page: nextPage });

  const needsServerFetch = hasMoreOnServer && (page > 1 || hasActiveTxFilters);
  const transactionsVersion = `${transactions.length}|${transactions[0]?.id ?? ""}`;
  const currentServerRequestKey = `${txFilterKey}|${page}|${transactionsVersion}`;

  React.useEffect(() => {
    if (!needsServerFetch) {
      return;
    }

    let cancelled = false;
    const timer = setTimeout(
      async () => {
        if (!cancelled) setLoadingServerKey(currentServerRequestKey);
        try {
          const params = new URLSearchParams({
            page: String(page),
            pageSize: String(MONEY_PAGE_SIZE),
            direction:
              tab === "money_in" ? "in" : tab === "money_out" ? "out" : "all",
            ws: workspaceFilter,
            method: methodFilter,
            status: statusFilter,
            q: search.trim(),
          });
          const res = await fetch(`/api/money/transactions?${params.toString()}`);
          if (res.ok && !cancelled) {
            const data = (await res.json()) as {
              items: TransactionRecord[];
              totalCount: number;
              page: number;
              totalPages: number;
            };
            setServerPageData({
              requestKey: currentServerRequestKey,
              ...data,
            });
          }
        } finally {
          if (!cancelled) setLoadingServerKey(null);
        }
      },
      search.trim().length > 0 ? 200 : 0,
    );

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    needsServerFetch,
    currentServerRequestKey,
    page,
    tab,
    workspaceFilter,
    methodFilter,
    statusFilter,
    search,
  ]);

  const loadingServerPage =
    needsServerFetch && loadingServerKey === currentServerRequestKey;

  const usingServerSlice =
    needsServerFetch &&
    serverPageData !== null &&
    serverPageData.requestKey === currentServerRequestKey;

  const totalTxItems = usingServerSlice
    ? serverPageData.totalCount
    : hasMoreOnServer
      ? (totalTransactionsCount ?? filteredTx.length)
      : filteredTx.length;
  const totalTxPages = Math.max(1, Math.ceil(totalTxItems / MONEY_PAGE_SIZE));
  const safeTxPage = Math.min(page, totalTxPages);
  const displayedTx = React.useMemo(() => {
    if (!usingServerSlice) {
      return filteredTx.slice(
        (safeTxPage - 1) * MONEY_PAGE_SIZE,
        safeTxPage * MONEY_PAGE_SIZE,
      );
    }
    if (safeTxPage !== 1 || optimisticTransactions.length === 0) {
      return serverPageData.items;
    }
    const q = deferredSearch.trim().toLowerCase();
    const scopeSet = new Set(scopedWorkspaceIds);
    const serverIds = new Set(serverPageData.items.map((t) => t.id));
    const matchingOptimistic = optimisticTransactions.filter((tx) => {
      if (serverIds.has(tx.id) || !scopeSet.has(tx.workspaceId)) return false;
      if (tab === "money_in" && tx.direction !== "in") return false;
      if (tab === "money_out" && tx.direction !== "out") return false;
      if (
        workspaceFilter !== "all" &&
        tx.workspaceId !== workspaceFilter
      ) {
        return false;
      }
      if (methodFilter !== "all" && tx.paymentMethod !== methodFilter) return false;
      if (statusFilter !== "all" && tx.status !== statusFilter) return false;
      if (!q) return true;
      return (
        tx.purpose.toLowerCase().includes(q) ||
        (tx.personName ?? "").toLowerCase().includes(q) ||
        (tx.referenceNumber ?? "").toLowerCase().includes(q) ||
        tx.category.toLowerCase().includes(q)
      );
    });
    return [...matchingOptimistic, ...serverPageData.items].slice(0, MONEY_PAGE_SIZE);
  }, [
    usingServerSlice,
    serverPageData,
    filteredTx,
    safeTxPage,
    optimisticTransactions,
    deferredSearch,
    scopedWorkspaceIds,
    tab,
    workspaceFilter,
    activeWorkspace.kind,
    methodFilter,
    statusFilter,
  ]);

  const receivables = localObligations.filter((o) => o.direction === "receivable");
  const payables = localObligations.filter((o) => o.direction === "payable");

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
              Money
            </h1>
            <Badge variant="neutral">{activeWorkspace.name}</Badge>
          </div>
          <p className="mt-1 text-xs sm:text-sm text-[var(--muted-foreground)]">
            Track money received, money paid, receivables, and payables.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/recurring"
            className="inline-flex h-8 items-center gap-1.5 rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs font-medium text-[var(--foreground)] transition-colors hover:bg-[var(--surface-subtle)]"
          >
            <Repeat className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
            Recurring
          </Link>
          <Button
            size="sm"
            variant="outline"
            onClick={() => openTxModal("in")}
          >
            <ArrowDownLeft className="h-4 w-4 text-[var(--money-in-accent)]" />
            Record Money In
          </Button>
          <Button size="sm" onClick={() => openTxModal("out")}>
            <ArrowUpRight className="h-4 w-4" />
            Record Money Out
          </Button>
        </div>
      </div>

      {(schemaPending || errorMessage) && (
        <SchemaPendingNotice
          moduleName="Money Ledger"
          schemaPending={schemaPending}
          errorMessage={errorMessage}
          onRetry={() => router.refresh()}
        />
      )}

      {recentOutTx && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 shadow-xs">
          <div className="min-w-0 text-xs text-[var(--foreground)]">
            <span className="font-semibold">Money Out saved:</span>{" "}
            <span className="font-medium">{recentOutTx.purpose}</span>{" "}
            <span className="tabular-nums text-[var(--money-out-text)] font-semibold">
              ({formatCurrency(recentOutTx.amount)})
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => setVoucherTx(recentOutTx)}
            >
              <FileText className="h-3.5 w-3.5" />
              Generate Payment Voucher
            </Button>
            <Link
              href={`/money/${recentOutTx.id}`}
              className="text-xs font-medium text-[var(--net-text)] hover:underline px-1.5"
            >
              View Transaction
            </Link>
            <button
              type="button"
              aria-label="Dismiss voucher banner"
              onClick={() => setRecentOutTx(null)}
              className="rounded-lg p-1 text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Summary Strip (database-aggregated settled payments only) */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Card tone="sage" className="p-4">
          <div className="text-xs font-medium text-[var(--money-in-text)]/80">
            Actual Money In
          </div>
          <div className="mt-1.5 text-xl font-semibold tabular-nums text-[var(--money-in-text)]">
            {formatCurrency(totalIn)}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--money-in-text)]/75">
            Recorded, proof attached & reconciled
          </div>
        </Card>
        <Card tone="coral" className="p-4">
          <div className="text-xs font-medium text-[var(--money-out-text)]/80">
            Actual Money Out
          </div>
          <div className="mt-1.5 text-xl font-semibold tabular-nums text-[var(--money-out-text)]">
            {formatCurrency(totalOut)}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--money-out-text)]/75">
            Completed outgoing payments only
          </div>
        </Card>
        <Card tone="blue" className="p-4">
          <div className="text-xs font-medium text-[var(--net-text)]/80">
            Actual Net Cash Flow
          </div>
          <div className="mt-1.5 text-xl font-semibold tabular-nums text-[var(--net-text)]">
            {formatCurrency(netCashFlow)}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--net-text)]/75">
            Excludes pending & cancelled entries
          </div>
        </Card>
      </div>

      {(summary.pendingCount > 0 ||
        summary.pendingIn > 0 ||
        summary.pendingOut > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--pending-border)] bg-[var(--pending-bg)] px-4 py-2.5 text-xs text-[var(--pending-text)]">
          <span>
            <strong className="font-semibold">
              Pending Payments ({summary.pendingCount})
            </strong>{" "}
            — Initiated or pending entries shown separately; not included in
            actual cash flow or settled obligations.
          </span>
          <span className="tabular-nums font-medium">
            Pending In: {formatCurrency(summary.pendingIn)} · Pending Out:{" "}
            {formatCurrency(summary.pendingOut)}
          </span>
        </div>
      )}

      {/* Tabs */}
      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="transactions">Transactions</TabsTrigger>
          <TabsTrigger value="money_in">Money In</TabsTrigger>
          <TabsTrigger value="money_out">Money Out</TabsTrigger>
          <TabsTrigger value="receivables">
            Receivables ({receivables.length})
          </TabsTrigger>
          <TabsTrigger value="payables">
            Payables ({payables.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] bg-[var(--money-in-bg)]/45 pb-3">
                <div>
                  <CardTitle className="text-[var(--money-in-text)]">
                    Recent Money In
                  </CardTitle>
                  <CardDescription>
                    Incoming receipts & customer payments
                  </CardDescription>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => openTxModal("in")}
                >
                  <ArrowDownLeft className="h-3.5 w-3.5 text-[var(--money-in-accent)]" />
                  Money In
                </Button>
              </CardHeader>
              <CardContent className="pt-3 divide-y divide-[var(--border)] text-xs">
                {transactions.filter((t) => t.direction === "in").length === 0 ? (
                  <p className="py-6 text-center text-[var(--muted-foreground)]">
                    No incoming receipts recorded yet.
                  </p>
                ) : (
                  transactions
                    .filter((t) => t.direction === "in")
                    .slice(0, 5)
                    .map((tx) => (
                      <Link
                        key={tx.id}
                        href={`/money/${tx.id}`}
                        className="flex items-center justify-between gap-2 rounded-[10px] px-1.5 -mx-1.5 py-2.5 transition-colors hover:bg-[var(--surface-subtle)]"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-[var(--foreground)]">
                            {tx.purpose}
                          </div>
                          <div className="text-[11px] text-[var(--muted-foreground)]">
                            {tx.personName ?? "No contact"} ·{" "}
                            {formatShortDate(tx.transactionDate)}
                          </div>
                          <div className="mt-0.5 text-[10px] text-[var(--muted-foreground)]">
                            {sourceLabel(tx.workspaceName)}
                          </div>
                        </div>
                        <span className="shrink-0 font-semibold tabular-nums text-[var(--money-in-text)]">
                          +{formatCurrency(tx.amount)}
                        </span>
                      </Link>
                    ))
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] bg-[var(--money-out-bg)]/45 pb-3">
                <div>
                  <CardTitle className="text-[var(--money-out-text)]">
                    Recent Money Out
                  </CardTitle>
                  <CardDescription>
                    Contractor, vendor & supplier payouts
                  </CardDescription>
                </div>
                <Button size="sm" onClick={() => openTxModal("out")}>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                  Money Out
                </Button>
              </CardHeader>
              <CardContent className="pt-3 divide-y divide-[var(--border)] text-xs">
                {transactions.filter((t) => t.direction === "out").length === 0 ? (
                  <p className="py-6 text-center text-[var(--muted-foreground)]">
                    No outgoing payments recorded yet.
                  </p>
                ) : (
                  transactions
                    .filter((t) => t.direction === "out")
                    .slice(0, 5)
                    .map((tx) => (
                      <Link
                        key={tx.id}
                        href={`/money/${tx.id}`}
                        className="flex items-center justify-between gap-2 rounded-[10px] px-1.5 -mx-1.5 py-2.5 transition-colors hover:bg-[var(--surface-subtle)]"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-[var(--foreground)]">
                            {tx.purpose}
                          </div>
                          <div className="text-[11px] text-[var(--muted-foreground)]">
                            {tx.personName ?? "No contact"} ·{" "}
                            {formatShortDate(tx.transactionDate)}
                          </div>
                          <div className="mt-0.5 text-[10px] text-[var(--muted-foreground)]">
                            {sourceLabel(tx.workspaceName)}
                          </div>
                        </div>
                        <span className="shrink-0 font-semibold tabular-nums text-[var(--money-out-text)]">
                          -{formatCurrency(tx.amount)}
                        </span>
                      </Link>
                    ))
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {(tab === "transactions" ||
          tab === "money_in" ||
          tab === "money_out") && (
          <div className="space-y-4">
            {/* Search & Filters */}
            <Card>
              <CardContent className="p-3.5 grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                <div
                  className={cn(
                    "relative",
                    showSourceFilter ? "sm:col-span-4" : "sm:col-span-6",
                  )}
                >
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--muted-foreground)]" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search person, purpose, category, or reference..."
                    className="pl-9"
                  />
                </div>
                {showSourceFilter && (
                  <div className="sm:col-span-3">
                    <select
                      value={workspaceFilter}
                      onChange={(e) => setWorkspaceFilter(e.target.value)}
                      className={SELECT_CONTROL_CLASS}
                    >
                      <option value="all">All sources</option>
                      {personalWorkspace && (
                        <option value={personalWorkspace.id}>General</option>
                      )}
                      {workspaces
                        .filter((workspace) => workspace.kind === "company")
                        .map((workspace) => (
                          <option key={workspace.id} value={workspace.id}>
                            {workspace.name}
                          </option>
                        ))}
                    </select>
                  </div>
                )}
                <div
                  className={cn(
                    showSourceFilter ? "sm:col-span-2" : "sm:col-span-3",
                  )}
                >
                  <select
                    value={methodFilter}
                    onChange={(e) => setMethodFilter(e.target.value)}
                    className={SELECT_CONTROL_CLASS}
                  >
                    <option value="all">All methods</option>
                    {PAYMENT_METHODS.map((m) => (
                      <option key={m} value={m}>
                        {m.replace("_", " ").toUpperCase()}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-3">
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className={SELECT_CONTROL_CLASS}
                  >
                    <option value="all">All statuses</option>
                    {PAYMENT_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s.replace("_", " ")}
                      </option>
                    ))}
                  </select>
                </div>
              </CardContent>
            </Card>

            {displayedTx.length === 0 && !loadingServerPage ? (
              <EmptyState
                icon={<IndianRupee className="h-5 w-5" />}
                title="Your ledger is ready."
                description="Record money received or money paid to track cash flow, references, and payment proof across all sources."
                actionLabel="Record Money Out"
                onAction={() => openTxModal("out")}
                secondaryLabel="Record Money In"
                onSecondaryAction={() => openTxModal("in")}
              />
            ) : (
              <>
                {/* Desktop Ledger Table */}
                <Card className="hidden md:block overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)] text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                        <tr>
                          <th className="px-4 py-3">Date</th>
                          <th className="px-4 py-3">Person</th>
                          <th className="px-4 py-3">Purpose & Category</th>
                          <th className="px-4 py-3">Source</th>
                          <th className="px-4 py-3">Method</th>
                          <th className="px-4 py-3">Status</th>
                          <th className="px-4 py-3 text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)]">
                        {displayedTx.map((tx) => (
                          <tr
                            key={tx.id}
                            className="transition-colors hover:bg-[var(--surface-subtle)]/70"
                          >
                            <td className="px-4 py-3 whitespace-nowrap text-[var(--muted-foreground)] tabular-nums">
                              {formatShortDate(tx.transactionDate)}
                            </td>
                            <td className="px-4 py-3 font-medium text-[var(--foreground)]">
                              {tx.personId ? (
                                <Link
                                  href={`/people/${tx.personId}`}
                                  className="hover:text-[var(--net-text)] hover:underline"
                                >
                                  {tx.personName}
                                </Link>
                              ) : (
                                <span className="text-[var(--muted-foreground)]">—</span>
                              )}
                            </td>
                            <td className="px-4 py-3">
                              <Link
                                href={`/money/${tx.id}`}
                                className="font-semibold text-[var(--foreground)] hover:text-[var(--net-text)] hover:underline"
                              >
                                {tx.purpose}
                              </Link>
                              <div className="text-[11px] text-[var(--muted-foreground)]">
                                {tx.category}
                                {tx.referenceNumber
                                  ? ` · Ref: ${tx.referenceNumber}`
                                  : ""}
                              </div>
                            </td>
                            <td className="px-4 py-3 text-[var(--muted-foreground)]">
                              {sourceLabel(tx.workspaceName)}
                            </td>
                            <td className="px-4 py-3 uppercase text-[var(--muted-foreground)]">
                              {tx.paymentMethod.replace("_", " ")}
                            </td>
                            <td className="px-4 py-3">
                              <Badge
                                variant={getTransactionStatusBadgeVariant(tx.status)}
                              >
                                {tx.status.replace("_", " ")}
                              </Badge>
                            </td>
                            <td
                              className={cn(
                                "px-4 py-3 text-right font-semibold tabular-nums whitespace-nowrap",
                                tx.direction === "in"
                                  ? "text-[var(--money-in-text)]"
                                  : "text-[var(--money-out-text)]",
                              )}
                            >
                              <div className="inline-flex items-center justify-end gap-2">
                                {tx.direction === "out" && (
                                  <button
                                    type="button"
                                    onClick={() => setVoucherTx(tx)}
                                    title="Generate Payment Voucher"
                                    className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--foreground)] hover:bg-[var(--surface-subtle)] cursor-pointer"
                                  >
                                    <FileText className="h-2.5 w-2.5" />
                                    Voucher
                                  </button>
                                )}
                                <Link href={`/money/${tx.id}`}>
                                  {tx.direction === "in" ? "+" : "-"}
                                  {formatCurrency(tx.amount)}
                                </Link>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>

                {/* Mobile Cards */}
                <div className="space-y-2.5 md:hidden">
                  {displayedTx.map((tx) => (
                    <Card key={tx.id} className="p-4">
                      <Link
                        href={`/money/${tx.id}`}
                        className="flex items-start justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-sm font-semibold text-[var(--foreground)]">
                            {tx.purpose}
                          </div>
                          <div className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                            {tx.personName ?? "No contact"} · {formatShortDate(tx.transactionDate)}
                          </div>
                          <div className="mt-0.5 text-[10px] text-[var(--muted-foreground)]">
                            {sourceLabel(tx.workspaceName)}
                          </div>
                        </div>
                        <span
                          className={cn(
                            "shrink-0 text-sm font-semibold tabular-nums",
                            tx.direction === "in"
                              ? "text-[var(--money-in-text)]"
                              : "text-[var(--money-out-text)]",
                          )}
                        >
                          {tx.direction === "in" ? "+" : "-"}
                          {formatCurrency(tx.amount)}
                        </span>
                      </Link>
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-2 text-[11px] text-[var(--muted-foreground)]">
                        <span>
                          {formatShortDate(tx.transactionDate)} ·{" "}
                          {tx.paymentMethod.replace("_", " ").toUpperCase()}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {tx.direction === "out" && (
                            <button
                              type="button"
                              onClick={() => setVoucherTx(tx)}
                              className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--foreground)] cursor-pointer"
                            >
                              <FileText className="h-2.5 w-2.5" />
                              Voucher
                            </button>
                          )}
                          <Badge
                            variant={getTransactionStatusBadgeVariant(tx.status)}
                          >
                            {tx.status.replace("_", " ")}
                          </Badge>
                        </div>
                      </div>
                    </Card>
                  ))}
                </div>

                <TablePagination
                  page={safeTxPage}
                  totalPages={totalTxPages}
                  totalItems={totalTxItems}
                  pageSize={MONEY_PAGE_SIZE}
                  onPageChange={setPage}
                  loading={loadingServerPage}
                  label="transactions"
                />
              </>
            )}
          </div>
        )}

        <TabsContent value="receivables">
          <ObligationsPanel
            title="Receivables"
            direction="receivable"
            items={receivables}
            onAdd={() => openObModal("receivable")}
            onRecordInstallment={(ob) => openTxModal("in", ob)}
          />
        </TabsContent>

        <TabsContent value="payables">
          <ObligationsPanel
            title="Payables"
            direction="payable"
            items={payables}
            onAdd={() => openObModal("payable")}
            onRecordInstallment={(ob) => openTxModal("out", ob)}
          />
        </TabsContent>
      </Tabs>

      {/* Record Money In / Out Modal */}
      {txModalOpen && (
        <RecordTransactionModal
          open={txModalOpen}
          onClose={() => setTxModalOpen(false)}
          initialDirection={direction}
          prefillObligation={prefillObligation}
          workspaces={workspaces}
          activeWorkspace={activeWorkspace}
          isSupportMode={isSupportMode}
          r2Configured={r2Configured}
          people={people}
          projects={projects}
          obligations={localObligations}
          customCategoriesByWorkspace={localCategoriesMap}
          onCategoryCreated={(cat) => {
            setOptimisticCategories((prev) =>
              prev.some((c) => c.id === cat.id) ? prev : [cat, ...prev],
            );
          }}
          onSaved={(newTx) => {
            setOptimisticTransactions((prev) =>
              prev.some((t) => t.id === newTx.id) ? prev : [newTx, ...prev],
            );
            if (newTx.direction === "out") {
              setRecentOutTx(newTx);
            }
            router.refresh();
          }}
        />
      )}

      {/* Create Receivable / Payable Obligation Modal */}
      <Dialog open={obModalOpen} onOpenChange={setObModalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader className="border-b border-[var(--border)] pb-3">
            <DialogTitle>
              Add {obDirection === "receivable" ? "Receivable" : "Payable"}
            </DialogTitle>
            <DialogDescription>
              Track an expected amount and record partial installments against
              it.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveObligation} className="space-y-3.5 p-5 pt-4">
            <WorkspaceDestinationField
              id="money-ob-workspace"
              label="Source"
              value={obWorkspaceId}
              onChange={(id) => {
                setObWorkspaceId(id);
                setObPersonId("");
              }}
            />
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                Title *
              </label>
              <Input
                required
                value={obTitle}
                onChange={(e) => setObTitle(e.target.value)}
                placeholder="Enter obligation title"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Expected Amount (₹) *
                </label>
                <Input
                  type="number"
                  min="1"
                  step="0.01"
                  required
                  value={obAmount}
                  onChange={(e) => setObAmount(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Due Date
                </label>
                <Input
                  type="date"
                  value={obDueDate}
                  onChange={(e) => setObDueDate(e.target.value)}
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                Person (optional)
              </label>
              <select
                value={obPersonId}
                onChange={(e) => setObPersonId(e.target.value)}
                className={SELECT_CONTROL_CLASS}
                disabled={!obWorkspaceId}
              >
                <option value="">None</option>
                {obWorkspacePeople.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.fullName}
                  </option>
                ))}
              </select>
            </div>
            <Textarea
              rows={2}
              placeholder="Notes"
              value={obNotes}
              onChange={(e) => setObNotes(e.target.value)}
            />
            {obError && (
              <p className="rounded-[12px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                {obError}
              </p>
            )}
            <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setObModalOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={savingOb}>
                {savingOb && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {voucherTx && (
        <PaymentVoucherDialog
          open={Boolean(voucherTx)}
          onClose={() => setVoucherTx(null)}
          transaction={voucherTx}
        />
      )}
    </div>
  );
}

function ObligationsPanel({
  title,
  direction,
  items,
  onAdd,
  onRecordInstallment,
}: {
  title: string;
  direction: "receivable" | "payable";
  items: ObligationRecord[];
  onAdd: () => void;
  onRecordInstallment: (ob: ObligationRecord) => void;
}) {
  const isReceivable = direction === "receivable";
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-[var(--foreground)]">{title}</h2>
        <Button size="sm" variant="outline" onClick={onAdd}>
          <Plus className="h-3.5 w-3.5" />
          Add {isReceivable ? "Receivable" : "Payable"}
        </Button>
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={<ArrowRight className="h-5 w-5" />}
          title={`No ${title.toLowerCase()} recorded`}
          description="Create an obligation to track expected amounts, due dates, and partial installments."
          actionLabel={`Add ${isReceivable ? "Receivable" : "Payable"}`}
          onAction={onAdd}
        />
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {items.map((ob) => (
            <Card key={ob.id} className="p-4 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-[var(--foreground)]">
                    {ob.title}
                  </div>
                  <div className="text-xs text-[var(--muted-foreground)]">
                    {ob.personName ?? ob.workspaceName}
                    {ob.dueDate ? ` · Due ${ob.dueDate}` : ""}
                  </div>
                </div>
                <Badge variant={getObligationStatusBadgeVariant(ob.status)}>
                  {ob.status}
                </Badge>
              </div>

              <div
                className={cn(
                  "grid grid-cols-3 gap-2 rounded-xl border p-2.5 text-xs tabular-nums",
                  isReceivable
                    ? "border-[var(--receivable-border)] bg-[var(--receivable-bg)]/55"
                    : "border-[var(--payable-border)] bg-[var(--payable-bg)]/55",
                )}
              >
                <div>
                  <div className="text-[10px] text-[var(--muted-foreground)]">Original</div>
                  <div className="font-semibold text-[var(--foreground)]">
                    {formatCurrency(ob.expectedAmount)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[var(--muted-foreground)]">Settled</div>
                  <div className="font-semibold text-[var(--money-in-text)]">
                    {formatCurrency(ob.settledAmount)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[var(--muted-foreground)]">Remaining</div>
                  <div
                    className={cn(
                      "font-semibold",
                      isReceivable
                        ? "text-[var(--receivable-text)]"
                        : "text-[var(--payable-text)]",
                    )}
                  >
                    {formatCurrency(ob.remainingAmount)}
                  </div>
                </div>
              </div>

              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]">
                <div
                  className="h-full rounded-full bg-[var(--money-in-accent)] transition-all"
                  style={{
                    width: `${Math.min(
                      100,
                      ob.expectedAmount > 0
                        ? Math.round((ob.settledAmount / ob.expectedAmount) * 100)
                        : 0,
                    )}%`,
                  }}
                />
              </div>

              {ob.status !== "settled" && ob.status !== "cancelled" && (
                <div className="flex justify-end">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => onRecordInstallment(ob)}
                  >
                    Record Installment
                  </Button>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

export interface CachedMoneyPayload {
  transactions: TransactionRecord[];
  totalTransactionsCount: number;
  obligations: ObligationRecord[];
  people: {
    id: string;
    workspaceId: string;
    fullName: string;
    mobile: string | null;
    associatedWorkspaceIds: string[];
  }[];
  projects: { id: string; workspaceId: string; name: string }[];
  customCategoriesByWorkspace: Record<string, WorkspaceCustomCategory[]>;
  summary: MoneyLedgerSummary;
}

export function MoneyCacheSync({
  data,
  schemaPending,
  errorMessage,
}: {
  data: CachedMoneyPayload;
  schemaPending: boolean;
  errorMessage?: string;
}) {
  return (
    <ModuleCacheSync
      moduleKey="money"
      data={data}
      schemaPending={schemaPending}
      errorMessage={errorMessage}
    />
  );
}

export function MoneyCachedFallback({
  initialTab = "overview",
}: {
  initialTab?: string;
}) {
  const cached = useCachedModuleSnapshot<CachedMoneyPayload>("money");
  if (!cached) {
    return (
      <InlineRoutePendingState
        title="Money"
        description="Loading ledger, obligations, and cash flow..."
      />
    );
  }
  return (
    <>
      <BackgroundSyncBanner />
      <MoneyManager
        transactions={cached.data.transactions}
        totalTransactionsCount={cached.data.totalTransactionsCount}
        obligations={cached.data.obligations}
        people={cached.data.people}
        projects={cached.data.projects}
        customCategoriesByWorkspace={cached.data.customCategoriesByWorkspace}
        summary={cached.data.summary}
        schemaPending={cached.schemaPending}
        initialTab={initialTab}
      />
    </>
  );
}

