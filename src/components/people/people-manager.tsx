"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Copy,
  ExternalLink,
  IndianRupee,
  Loader2,
  MessageCircle,
  Phone,
  QrCode,
  Search,
  UserPlus,
  Users,
} from "lucide-react";
import {
  BackgroundSyncBanner,
  ModuleCacheSync,
  useCachedModuleSnapshot,
} from "@/components/cache/module-cache-bridge";
import { SchemaPendingNotice } from "@/components/feedback/schema-pending-notice";
import {
  EmptyState,
  ErrorState,
  InlineRoutePendingState,
} from "@/components/feedback/status-states";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
import { addPersonUpiAction } from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import {
  buildDirectPersonUpiIntent,
  buildUpiPaymentUri,
  selectPreferredUpiAccount,
} from "@/lib/finance/upi";
import { formatCurrency } from "@/lib/format";
import {
  MODULE_ICON_TONES,
  SELECT_CONTROL_CLASS,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import {
  PERSON_ROLE_LABELS,
  PERSON_ROLES,
} from "@/lib/validation/business-constants";

const AddPersonModal = dynamic(
  () =>
    import("@/components/people/add-person-modal").then(
      (mod) => mod.AddPersonModal,
    ),
  { ssr: false },
);

const PAGE_SIZE = 25;
import type {
  PersonRecord,
  PersonRole,
  PersonUpiRecord,
} from "@/types/workspace";

const ROLE_LABELS = PERSON_ROLE_LABELS;

type SortKey = "recent" | "last_payment" | "paid" | "received";

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(d);
}

function waHref(phone: string | null): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D+/g, "");
  if (!digits) return null;
  return `https://wa.me/${digits.length === 10 ? `91${digits}` : digits}`;
}

export function PeopleManager({
  initialPeople,
  schemaPending,
  errorMessage,
}: {
  initialPeople: PersonRecord[];
  schemaPending: boolean;
  errorMessage?: string;
}) {
  const router = useRouter();
  const { workspaces, activeWorkspace, scopedWorkspaceIds } = useWorkspace();
  const hasLoadError = schemaPending || Boolean(errorMessage);

  const [optimisticPeople, setOptimisticPeople] = React.useState<
    PersonRecord[]
  >([]);
  const [optimisticUpis, setOptimisticUpis] = React.useState<
    Record<string, PersonUpiRecord[]>
  >({});

  const localPeople = React.useMemo(() => {
    const scopeSet = new Set(scopedWorkspaceIds);
    const existingIds = new Set(initialPeople.map((p) => p.id));
    const pending = optimisticPeople.filter(
      (p) =>
        !existingIds.has(p.id) &&
        (scopeSet.has(p.workspaceId) ||
          p.associations.some((a) => scopeSet.has(a.workspaceId))),
    );
    return [...pending, ...initialPeople].map((p) => {
      const addedUpis = optimisticUpis[p.id];
      if (!addedUpis || addedUpis.length === 0) return p;
      const existingUpiIds = new Set(
        (p.upiAccounts ?? []).map((u) => u.upiId.toLowerCase()),
      );
      const uniqueAdded = addedUpis.filter(
        (u) => !existingUpiIds.has(u.upiId.toLowerCase()),
      );
      if (uniqueAdded.length === 0) return p;
      return {
        ...p,
        upiAccounts: [...uniqueAdded, ...(p.upiAccounts ?? [])],
      };
    });
  }, [initialPeople, optimisticPeople, optimisticUpis, scopedWorkspaceIds]);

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

  const [search, setSearch] = React.useState("");
  const deferredSearch = React.useDeferredValue(search);
  const [roleFilter, setRoleFilter] = React.useState<string>("all");
  const [workspaceFilter, setWorkspaceFilter] = React.useState<string>("all");
  const [sortBy, setSortBy] = React.useState<SortKey>("recent");
  const [pageState, setPageState] = React.useState({ key: "", page: 1 });
  const [isAddOpen, setIsAddOpen] = React.useState(false);

  // Direct UPI Pay initiation & fallback state (never creates a transaction automatically)
  const [upiPrompt, setUpiPrompt] = React.useState<
    | {
        mode: "launch";
        person: PersonRecord;
        uri: string;
        upiAccount: PersonUpiRecord;
        allActiveUpis: PersonUpiRecord[];
        launchFailed: boolean;
      }
    | {
        mode: "missing";
        person: PersonRecord;
        workspaceId: string;
      }
    | null
  >(null);
  const [copiedUpi, setCopiedUpi] = React.useState(false);
  const [newUpiId, setNewUpiId] = React.useState("");
  const [newUpiLabel, setNewUpiLabel] = React.useState("");
  const [savingUpi, setSavingUpi] = React.useState(false);
  const [upiError, setUpiError] = React.useState<string | null>(null);

  // Add Person modal state
  function openAddModal() {
    setIsAddOpen(true);
  }

  function launchUpiUri(uri: string): boolean {
    try {
      window.location.assign(uri);
      return true;
    } catch {
      return false;
    }
  }

  function handleDirectPay(person: PersonRecord) {
    const preferredWsId =
      activeWorkspace.kind !== "consolidated" &&
      (person.workspaceId === activeWorkspace.id ||
        person.associations.some((a) => a.workspaceId === activeWorkspace.id))
        ? activeWorkspace.id
        : person.associations[0]?.workspaceId ?? person.workspaceId;

    setCopiedUpi(false);
    setUpiError(null);
    setNewUpiId("");
    setNewUpiLabel("");

    const intent = buildDirectPersonUpiIntent(person, preferredWsId);
    if (!intent.ok) {
      setUpiPrompt({
        mode: "missing",
        person,
        workspaceId: preferredWsId,
      });
      return;
    }

    const activeUpis = (person.upiAccounts ?? []).filter((u) => u.isActive);
    const launched = launchUpiUri(intent.uri);
    setUpiPrompt({
      mode: "launch",
      person,
      uri: intent.uri,
      upiAccount: intent.upiAccount,
      allActiveUpis: activeUpis.length > 0 ? activeUpis : [intent.upiAccount],
      launchFailed: !launched,
    });
  }

  function handleSelectUpiInPrompt(upiAccountId: string) {
    if (!upiPrompt || upiPrompt.mode !== "launch") return;
    const chosen = upiPrompt.allActiveUpis.find((u) => u.id === upiAccountId);
    if (!chosen) return;
    const nextUri = buildUpiPaymentUri({
      upiId: chosen.upiId,
      payeeName: upiPrompt.person.fullName,
      currency: "INR",
    });
    if (!nextUri) return;
    setCopiedUpi(false);
    setUpiPrompt({
      ...upiPrompt,
      upiAccount: chosen,
      uri: nextUri,
      launchFailed: false,
    });
  }

  async function handleCopyUpi(upiId: string) {
    try {
      await navigator.clipboard?.writeText(upiId);
      setCopiedUpi(true);
      setTimeout(() => setCopiedUpi(false), 2000);
    } catch {
      setUpiError("Copy failed — please select and copy the UPI ID manually.");
    }
  }

  async function handleSaveMissingUpi(e: React.FormEvent) {
    e.preventDefault();
    if (!upiPrompt || upiPrompt.mode !== "missing" || savingUpi) return;
    setSavingUpi(true);
    setUpiError(null);

    const { person, workspaceId } = upiPrompt;
    const res = await addPersonUpiAction({
      workspaceId,
      personId: person.id,
      upiId: newUpiId,
      label: newUpiLabel,
      isDefault: true,
      isActive: true,
    });
    setSavingUpi(false);

    if (res.status === "error" || !res.data) {
      setUpiError(res.message ?? "Unable to save UPI ID.");
      return;
    }

    const savedUpi: PersonUpiRecord = {
      id: res.data.id,
      workspaceId,
      personId: person.id,
      upiId: res.data.upiId,
      displayName: null,
      label: newUpiLabel.trim() || null,
      isActive: true,
      isDefault: true,
      qrDocumentId: null,
      createdAt: new Date().toISOString(),
    };
    setOptimisticUpis((prev) => ({
      ...prev,
      [person.id]: [savedUpi, ...(prev[person.id] ?? [])],
    }));
    invalidateModulesForDomain("upi");

    const nextIntent = buildDirectPersonUpiIntent(
      {
        fullName: person.fullName,
        upiAccounts: [savedUpi, ...(person.upiAccounts ?? [])],
      },
      workspaceId,
    );
    const allActiveUpis = [savedUpi, ...(person.upiAccounts ?? [])].filter(
      (u) => u.isActive,
    );
    const preferred = selectPreferredUpiAccount(allActiveUpis, workspaceId);
    if (nextIntent.ok) {
      const launched = launchUpiUri(nextIntent.uri);
      setUpiPrompt({
        mode: "launch",
        person,
        uri: nextIntent.uri,
        upiAccount: preferred ?? nextIntent.upiAccount,
        allActiveUpis,
        launchFailed: !launched,
      });
    } else {
      setUpiPrompt(null);
    }
  }

  const filtered = React.useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    const list = localPeople.filter((p) => {
      if (
        workspaceFilter !== "all" &&
        activeWorkspace.kind === "consolidated" &&
        p.workspaceId !== workspaceFilter &&
        !p.associations.some((a) => a.workspaceId === workspaceFilter)
      ) {
        return false;
      }
      if (roleFilter !== "all" && !p.roles.includes(roleFilter as PersonRole)) {
        return false;
      }
      if (!q) return true;
      return (
        p.fullName.toLowerCase().includes(q) ||
        (p.mobile ?? "").toLowerCase().includes(q) ||
        (p.city ?? "").toLowerCase().includes(q) ||
        (p.businessName ?? "").toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (sortBy === "paid") return b.totalPaid - a.totalPaid;
      if (sortBy === "received") return b.totalReceived - a.totalReceived;
      if (sortBy === "last_payment") {
        return (b.lastTransactionAt ?? "").localeCompare(
          a.lastTransactionAt ?? "",
        );
      }
      return b.createdAt.localeCompare(a.createdAt);
    });
  }, [
    localPeople,
    deferredSearch,
    roleFilter,
    workspaceFilter,
    activeWorkspace.kind,
    sortBy,
  ]);

  const filterKey = `${deferredSearch}|${roleFilter}|${workspaceFilter}|${sortBy}|${activeWorkspace.id}`;
  const page = pageState.key === filterKey ? pageState.page : 1;
  const setPage = (nextPage: number) => setPageState({ key: filterKey, page: nextPage });

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginatedPeople = React.useMemo(
    () => filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filtered, safePage],
  );

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div
            className={cn(
              "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border",
              MODULE_ICON_TONES.people,
            )}
          >
            <Users className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
                People
              </h1>
              <Badge variant="pink">{initialPeople.length}</Badge>
            </div>
            <p className="mt-1 text-xs sm:text-sm text-[var(--muted-foreground)]">
              Customers, vendors, contractors, employees, suppliers, and property
              owners in {activeWorkspace.name}.
            </p>
          </div>
        </div>

        <Button size="sm" onClick={openAddModal} className="self-start">
          <UserPlus className="h-4 w-4" />
          Add Person
        </Button>
      </div>

      {hasLoadError && (
        <SchemaPendingNotice
          moduleName="People Directory"
          schemaPending={schemaPending}
          errorMessage={errorMessage}
          onRetry={() => router.refresh()}
        />
      )}

      {/* Filter Toolbar */}
      <Card>
        <CardContent className="p-3.5 grid grid-cols-1 gap-2.5 sm:grid-cols-12 sm:items-center">
          <div
            className={cn(
              "relative",
              activeWorkspace.kind === "consolidated"
                ? "sm:col-span-4"
                : "sm:col-span-5",
            )}
          >
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--muted-foreground)]" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name, mobile, or city..."
              className="pl-9"
            />
          </div>

          {activeWorkspace.kind === "consolidated" && (
            <div className="sm:col-span-3">
              <select
                value={workspaceFilter}
                onChange={(e) => setWorkspaceFilter(e.target.value)}
                aria-label="Filter by company"
                className={SELECT_CONTROL_CLASS}
              >
                <option value="all">All companies</option>
                {workspaces
                  .filter((w) => w.kind === "company")
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
              </select>
            </div>
          )}

          <div
            className={cn(
              activeWorkspace.kind === "consolidated"
                ? "sm:col-span-2"
                : "sm:col-span-4",
            )}
          >
            <select
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              aria-label="Filter by role"
              className={SELECT_CONTROL_CLASS}
            >
              <option value="all">All roles</option>
              {PERSON_ROLES.map((role) => (
                <option key={role} value={role}>
                  {ROLE_LABELS[role]}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-3">
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              aria-label="Sort contacts"
              className={SELECT_CONTROL_CLASS}
            >
              <option value="recent">Recently added</option>
              <option value="last_payment">Last payment</option>
              <option value="paid">Total paid (high → low)</option>
              <option value="received">Total received (high → low)</option>
            </select>
          </div>
        </CardContent>
      </Card>

      {/* Empty or Error State */}
      {hasLoadError && localPeople.length === 0 ? (
        <ErrorState
          title="Could not load People Directory"
          description={
            errorMessage ??
            "The server could not fetch your contacts right now. No contacts were modified or deleted."
          }
          onRetry={() => router.refresh()}
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<Users className="h-5 w-5" />}
          title={
            localPeople.length === 0
              ? "No contacts in this workspace yet."
              : "No matching contacts found."
          }
          description={
            localPeople.length === 0
              ? "Save customers, contractors, vendors, and suppliers to connect every payment and follow-up."
              : "Try clearing the search query, company, or role filter."
          }
          actionLabel="Add Person"
          onAction={openAddModal}
        />
      ) : (
        <>
          {/* Desktop Table */}
          <Card className="hidden md:block overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)] text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                  <tr>
                    <th className="px-4 py-3">Name</th>
                    <th className="px-4 py-3">Mobile</th>
                    <th className="px-4 py-3">Roles</th>
                    <th className="px-4 py-3">Associated Companies</th>
                    <th className="px-4 py-3 text-right">Received</th>
                    <th className="px-4 py-3 text-right">Paid</th>
                    <th className="px-4 py-3">Last Transaction</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {paginatedPeople.map((p) => (
                    <tr
                      key={p.id}
                      className="transition-colors hover:bg-[var(--surface-subtle)]/70"
                    >
                      <td className="px-4 py-3">
                        <Link
                          href={`/people/${p.id}`}
                          className="font-semibold text-[var(--foreground)] hover:text-[var(--net-text)] hover:underline"
                        >
                          {p.fullName}
                        </Link>
                        {(p.businessName || p.city) && (
                          <div className="text-[11px] text-[var(--muted-foreground)]">
                            {[p.businessName, p.city].filter(Boolean).join(" · ")}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 tabular-nums text-[var(--foreground)]">
                        {p.mobile ?? "—"}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1">
                          {p.roles.length > 0 ? (
                            p.roles.map((r) => (
                              <Badge key={r} variant="pink">
                                {ROLE_LABELS[r]}
                              </Badge>
                            ))
                          ) : (
                            <span className="text-[11px] text-[var(--muted-foreground)]">
                              —
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1">
                          {(p.associations.length > 0
                            ? p.associations
                            : [
                                {
                                  workspaceId: p.workspaceId,
                                  workspaceName: p.workspaceName,
                                },
                              ]
                          ).map((assoc) => (
                            <Badge key={assoc.workspaceId} variant="neutral">
                              {assoc.workspaceName}
                            </Badge>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-semibold tabular-nums text-[var(--money-in-text)]">
                        <div>{formatCurrency(p.totalReceived)}</div>
                        {p.pendingReceived > 0 && (
                          <div className="text-[10px] font-medium text-[var(--pending-text)]">
                            Pending: {formatCurrency(p.pendingReceived)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold tabular-nums text-[var(--money-out-text)]">
                        <div>{formatCurrency(p.totalPaid)}</div>
                        {p.pendingPaid > 0 && (
                          <div className="text-[10px] font-medium text-[var(--pending-text)]">
                            Pending: {formatCurrency(p.pendingPaid)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-[11px] text-[var(--muted-foreground)] whitespace-nowrap">
                        {p.lastTransactionAt ? formatDate(p.lastTransactionAt) : "—"}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {p.mobile && (
                            <a
                              href={`tel:${p.mobile}`}
                              title="Call"
                              className="inline-flex h-7 w-7 items-center justify-center rounded-[10px] border border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--surface-subtle)] hover:text-[var(--foreground)]"
                            >
                              <Phone className="h-3.5 w-3.5" />
                            </a>
                          )}
                          {waHref(p.mobile) && (
                            <a
                              href={waHref(p.mobile)!}
                              target="_blank"
                              rel="noreferrer"
                              title="WhatsApp"
                              className="inline-flex h-7 w-7 items-center justify-center rounded-[10px] border border-[var(--money-in-border)] bg-[var(--money-in-bg)] text-[var(--money-in-text)] transition-colors hover:opacity-85"
                            >
                              <MessageCircle className="h-3.5 w-3.5" />
                            </a>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => handleDirectPay(p)}
                            className="h-7 px-2 text-[11px]"
                          >
                            <IndianRupee className="h-3 w-3" />
                            Pay
                          </Button>
                          <Link
                            href={`/people/${p.id}`}
                            className="inline-flex items-center gap-1 rounded-[10px] px-2 py-1 font-medium text-[var(--muted-foreground)] transition-colors hover:bg-[var(--surface-subtle)] hover:text-[var(--foreground)]"
                          >
                            Open <ArrowRight className="h-3 w-3" />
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
            {paginatedPeople.map((p) => (
              <Card key={p.id} className="p-4">
                <Link href={`/people/${p.id}`} className="block">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-[var(--foreground)]">
                        {p.fullName}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-xs text-[var(--muted-foreground)] tabular-nums">
                        <Phone className="h-3 w-3" />
                        {p.mobile ?? "No phone"}
                      </div>
                    </div>
                    <Badge variant="outline">{p.workspaceName}</Badge>
                  </div>

                  <div className="mt-2.5 flex flex-wrap gap-1">
                    {p.roles.map((r) => (
                      <Badge key={r} variant="pink">
                        {ROLE_LABELS[r]}
                      </Badge>
                    ))}
                  </div>

                  <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-xs tabular-nums">
                    <span className="text-[var(--muted-foreground)]">
                      In:{" "}
                      <strong className="text-[var(--money-in-text)]">
                        {formatCurrency(p.totalReceived)}
                      </strong>
                    </span>
                    <span className="text-[var(--muted-foreground)]">
                      Out:{" "}
                      <strong className="text-[var(--money-out-text)]">
                        {formatCurrency(p.totalPaid)}
                      </strong>
                    </span>
                  </div>
                </Link>

                <div className="mt-3 flex items-center justify-between gap-2 border-t border-[var(--border)] pt-2.5">
                  <div className="flex items-center gap-1.5">
                    {p.mobile && (
                      <a
                        href={`tel:${p.mobile}`}
                        className="inline-flex h-8 items-center gap-1 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs font-medium text-[var(--foreground)]"
                      >
                        <Phone className="h-3.5 w-3.5" />
                        Call
                      </a>
                    )}
                    {waHref(p.mobile) && (
                      <a
                        href={waHref(p.mobile)!}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex h-8 items-center gap-1 rounded-[10px] border border-[var(--money-in-border)] bg-[var(--money-in-bg)] px-2.5 text-xs font-medium text-[var(--money-in-text)]"
                      >
                        <MessageCircle className="h-3.5 w-3.5" />
                        WhatsApp
                      </a>
                    )}
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => handleDirectPay(p)}
                  >
                    <IndianRupee className="h-3.5 w-3.5" />
                    Pay
                  </Button>
                </div>
              </Card>
            ))}
          </div>

          <TablePagination
            page={safePage}
            totalPages={totalPages}
            totalItems={filtered.length}
            pageSize={PAGE_SIZE}
            onPageChange={setPage}
            label="people"
          />
        </>
      )}

      {/* Add Person Modal */}
      {isAddOpen && (
        <AddPersonModal
          open={isAddOpen}
          onClose={() => setIsAddOpen(false)}
          workspaces={workspaces}
          activeWorkspace={activeWorkspace}
          onSaved={(saved) => {
            const primaryWsId = saved.workspaceId ?? activeWorkspace.id;
            const primaryWs = workspaces.find((w) => w.id === primaryWsId);
            const wsIds =
              saved.workspaceIds && saved.workspaceIds.length > 0
                ? saved.workspaceIds
                : [primaryWsId];
            const optimistic: PersonRecord = {
              id: saved.id,
              workspaceId: primaryWsId,
              workspaceName: primaryWs?.name ?? "Workspace",
              fullName: saved.fullName,
              countryCode: "+91",
              mobile: saved.mobile ?? null,
              alternatePhone: null,
              email: saved.email ?? null,
              roles: saved.roles ?? [],
              address: null,
              city: saved.city ?? null,
              notes: null,
              generalNotes: null,
              businessName: saved.businessName ?? null,
              gstin: null,
              tags: [],
              lastContactedAt: null,
              createdAt: new Date().toISOString(),
              totalReceived: 0,
              totalPaid: 0,
              pendingReceived: 0,
              pendingPaid: 0,
              lastTransactionAt: null,
              associations: wsIds.map((wsId) => {
                const ws = workspaces.find((w) => w.id === wsId);
                return {
                  personId: saved.id,
                  workspaceId: wsId,
                  workspaceName: ws?.name ?? "Workspace",
                  workspaceKind: ws?.kind === "personal" ? "personal" : "company",
                  roles: saved.roles ?? [],
                  companyNotes: null,
                  tags: [],
                  isActive: true,
                  associatedAt: new Date().toISOString(),
                };
              }),
              upiAccounts: [],
            };
            setOptimisticPeople((prev) =>
              prev.some((p) => p.id === saved.id) ? prev : [optimistic, ...prev],
            );
            router.refresh();
          }}
        />
      )}

      {/* Direct UPI Initiation / Missing UPI Prompt */}
      <Dialog
        open={Boolean(upiPrompt)}
        onOpenChange={(open) => {
          if (!open) {
            setUpiPrompt(null);
            setUpiError(null);
            setCopiedUpi(false);
          }
        }}
      >
        <DialogContent className="max-w-md">
          {upiPrompt?.mode === "missing" ? (
            <>
              <DialogHeader className="border-b border-[var(--border)] pb-3">
                <DialogTitle className="flex items-center gap-2">
                  <QrCode className="h-4 w-4 text-[var(--muted-foreground)]" />
                  Add a UPI ID for {upiPrompt.person.fullName}
                </DialogTitle>
                <DialogDescription>
                  No saved active UPI ID exists for this contact yet. Save their UPI ID first to launch direct UPI payments.
                </DialogDescription>
              </DialogHeader>
              <form
                onSubmit={handleSaveMissingUpi}
                className="space-y-3.5 p-5 pt-4"
              >
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                    UPI ID *
                  </label>
                  <Input
                    required
                    autoFocus
                    value={newUpiId}
                    onChange={(e) => setNewUpiId(e.target.value)}
                    placeholder="name@bank"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                    Label (optional)
                  </label>
                  <Input
                    value={newUpiLabel}
                    onChange={(e) => setNewUpiLabel(e.target.value)}
                    placeholder="Primary, Business, Personal..."
                  />
                </div>
                {upiError && (
                  <p className="rounded-[12px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                    {upiError}
                  </p>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
                  <Link
                    href={`/people/${upiPrompt.person.id}`}
                    className={buttonVariants({ variant: "outline", size: "sm" })}
                  >
                    Open Profile
                  </Link>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setUpiPrompt(null)}
                    >
                      Close
                    </Button>
                    <Button type="submit" size="sm" disabled={savingUpi}>
                      {savingUpi && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      )}
                      Save &amp; Pay via UPI
                    </Button>
                  </div>
                </div>
              </form>
            </>
          ) : upiPrompt?.mode === "launch" ? (
            <>
              <DialogHeader className="border-b border-[var(--border)] pb-3">
                <DialogTitle className="flex items-center gap-2">
                  <IndianRupee className="h-4 w-4 text-[var(--foreground)]" />
                  Pay {upiPrompt.person.fullName} via UPI
                </DialogTitle>
                <DialogDescription>
                  Using saved{upiPrompt.upiAccount.isDefault ? " default" : ""} UPI destination
                  {upiPrompt.upiAccount.label
                    ? ` (${upiPrompt.upiAccount.label})`
                    : ""}
                  .
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-3.5 p-5 pt-4 text-xs">
                {upiPrompt.allActiveUpis.length > 1 && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                      Saved UPI Account
                    </label>
                    <select
                      value={upiPrompt.upiAccount.id}
                      onChange={(e) => handleSelectUpiInPrompt(e.target.value)}
                      className={SELECT_CONTROL_CLASS}
                    >
                      {upiPrompt.allActiveUpis.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.upiId}
                          {u.displayName ? ` · ${u.displayName}` : ""}
                          {u.label ? ` (${u.label})` : ""}
                          {u.isDefault ? " · Preferred" : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2 rounded-[12px] border border-[var(--border)] bg-[var(--surface-subtle)]/70 px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div className="text-[11px] text-[var(--muted-foreground)]">
                      Recipient UPI ID
                    </div>
                    <div className="truncate font-mono text-sm font-semibold text-[var(--foreground)]">
                      {upiPrompt.upiAccount.upiId}
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => handleCopyUpi(upiPrompt.upiAccount.upiId)}
                  >
                    <Copy className="h-3.5 w-3.5" />
                    {copiedUpi ? "Copied" : "Copy UPI ID"}
                  </Button>
                </div>

                {upiPrompt.launchFailed && (
                  <p className="rounded-[12px] border border-[var(--pending-border)] bg-[var(--pending-bg)] px-3 py-2 text-[11px] text-[var(--pending-text)]">
                    Your browser or device could not open a UPI handler automatically. Copy the UPI ID above and complete payment inside Google Pay, PhonePe, Paytm, or BHIM.
                  </p>
                )}

                <p className="text-[11px] leading-relaxed text-[var(--muted-foreground)]">
                  Supported mobile browsers launch your installed UPI app automatically. On desktop or unsupported browsers, use <strong>Copy UPI ID</strong> and pay via any UPI app. Business OS never marks a payment as paid, completed, or verified until you manually record it in Money Out.
                </p>

                {upiError && (
                  <p className="rounded-[12px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                    {upiError}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
                  <a
                    href={upiPrompt.uri}
                    className={buttonVariants({ size: "sm" })}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Open UPI App
                  </a>
                  <div className="flex items-center gap-2">
                    <Link
                      href="/money?tab=money_out"
                      className={buttonVariants({
                        variant: "outline",
                        size: "sm",
                      })}
                    >
                      Record in Money Out
                    </Link>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setUpiPrompt(null)}
                    >
                      Done
                    </Button>
                  </div>
                </div>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function PeopleCacheSync({
  data,
  schemaPending,
  errorMessage,
}: {
  data: PersonRecord[];
  schemaPending: boolean;
  errorMessage?: string;
}) {
  return (
    <ModuleCacheSync
      moduleKey="people"
      data={data}
      schemaPending={schemaPending}
      errorMessage={errorMessage}
    />
  );
}

export function PeopleCachedFallback() {
  const cached = useCachedModuleSnapshot<PersonRecord[]>("people");
  if (!cached) {
    return (
      <InlineRoutePendingState
        title="People"
        description="Loading contacts & balances..."
      />
    );
  }
  return (
    <>
      <BackgroundSyncBanner />
      <PeopleManager
        initialPeople={cached.data}
        schemaPending={cached.schemaPending}
      />
    </>
  );
}

