"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  IndianRupee,
  Loader2,
  MessageCircle,
  Phone,
  Search,
  UserPlus,
  Users,
} from "lucide-react";
import { AddPersonModal } from "@/components/people/add-person-modal";
import { SchemaPendingNotice } from "@/components/feedback/schema-pending-notice";
import { EmptyState } from "@/components/feedback/status-states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useWorkspace } from "@/context/workspace-context";
import { recordTransactionAction } from "@/lib/actions/business-actions";
import { formatCurrency } from "@/lib/format";
import { uploadDocumentToR2Client } from "@/lib/r2/upload-proof-client";
import {
  MODULE_ICON_TONES,
  SELECT_CONTROL_CLASS,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import {
  PAYMENT_METHODS,
  PERSON_ROLES,
} from "@/lib/validation/business-schemas";
import type {
  PaymentMethod,
  PersonRecord,
  PersonRole,
} from "@/types/workspace";

const ROLE_LABELS: Record<PersonRole, string> = {
  customer: "Customer",
  vendor: "Vendor",
  contractor: "Contractor",
  employee: "Employee",
  supplier: "Supplier",
  property_owner: "Property Owner",
  broker: "Broker",
  labour: "Labour",
  business_partner: "Partner",
  other: "Other",
};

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
}: {
  initialPeople: PersonRecord[];
  schemaPending: boolean;
}) {
  const router = useRouter();
  const { workspaces, activeWorkspace, r2Configured } = useWorkspace();

  const [search, setSearch] = React.useState("");
  const [roleFilter, setRoleFilter] = React.useState<string>("all");
  const [workspaceFilter, setWorkspaceFilter] = React.useState<string>("all");
  const [sortBy, setSortBy] = React.useState<SortKey>("recent");
  const [isAddOpen, setIsAddOpen] = React.useState(false);

  // Quick Record Payment from People row/card
  const [payTarget, setPayTarget] = React.useState<PersonRecord | null>(null);
  const [payDirection, setPayDirection] = React.useState<"in" | "out">("out");
  const [payAmount, setPayAmount] = React.useState("");
  const [payDate, setPayDate] = React.useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [payPurpose, setPayPurpose] = React.useState("");
  const [payMethod, setPayMethod] = React.useState<PaymentMethod>("upi");
  const [payReference, setPayReference] = React.useState("");
  const [payProof, setPayProof] = React.useState<File | null>(null);
  const [paySaving, setPaySaving] = React.useState(false);
  const [payError, setPayError] = React.useState<string | null>(null);

  // Add Person modal state
  function openAddModal() {
    setIsAddOpen(true);
  }

  function openPayModal(person: PersonRecord, dir: "in" | "out" = "out") {
    setPayTarget(person);
    setPayDirection(dir);
    setPayAmount("");
    setPayPurpose("");
    setPayReference("");
    setPayProof(null);
    setPayError(null);
  }

  async function handleQuickPay(e: React.FormEvent) {
    e.preventDefault();
    if (!payTarget || paySaving) return;
    setPaySaving(true);
    setPayError(null);

    const res = await recordTransactionAction({
      workspaceId: payTarget.workspaceId,
      direction: payDirection,
      amount: Number(payAmount),
      transactionDate: payDate,
      purpose: payPurpose,
      category: payDirection === "in" ? "Receipt" : "Payment",
      paymentMethod: payMethod,
      referenceNumber: payReference,
      status: payProof && r2Configured ? "proof_attached" : "recorded",
      personId: payTarget.id,
    });

    if (res.status === "error") {
      setPaySaving(false);
      setPayError(res.message ?? "Unable to save transaction.");
      return;
    }

    if (payProof && r2Configured && res.data?.id) {
      const up = await uploadDocumentToR2Client({
        workspaceId: payTarget.workspaceId,
        category: "payment_proofs",
        title: `Proof: ${payPurpose}`,
        file: payProof,
        personId: payTarget.id,
        transactionId: res.data.id,
      });
      if (!up.ok) {
        setPaySaving(false);
        setPayError(`Payment saved, but proof upload failed: ${up.error}`);
        router.refresh();
        return;
      }
    }

    setPaySaving(false);
    setPayTarget(null);
    router.refresh();
  }

  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = initialPeople.filter((p) => {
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
    initialPeople,
    search,
    roleFilter,
    workspaceFilter,
    activeWorkspace.kind,
    sortBy,
  ]);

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

      {schemaPending && <SchemaPendingNotice moduleName="People Directory" />}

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

      {/* Empty State */}
      {filtered.length === 0 ? (
        <EmptyState
          icon={<Users className="h-5 w-5" />}
          title={
            initialPeople.length === 0
              ? "No contacts in this workspace yet."
              : "No matching contacts found."
          }
          description={
            initialPeople.length === 0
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
                  {filtered.map((p) => (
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
                            onClick={() => openPayModal(p, "out")}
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
            {filtered.map((p) => (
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
                    onClick={() => openPayModal(p, "out")}
                  >
                    <IndianRupee className="h-3.5 w-3.5" />
                    Pay / Receive
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        </>
      )}

      {/* Add Person Modal */}
      {isAddOpen && (
        <AddPersonModal
          open={isAddOpen}
          onClose={() => setIsAddOpen(false)}
          workspaces={workspaces}
          activeWorkspace={activeWorkspace}
        />
      )}

      {/* Quick Record Payment Modal bound to Person & Company */}
      <Dialog
        open={Boolean(payTarget)}
        onOpenChange={(open) => {
          if (!open) setPayTarget(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader className="border-b border-[var(--border)] pb-3">
            <DialogTitle>
              {payDirection === "in"
                ? `Money In from ${payTarget?.fullName ?? ""}`
                : `Money Out to ${payTarget?.fullName ?? ""}`}
            </DialogTitle>
            <DialogDescription>
              Company: {payTarget?.workspaceName} — Updates ledger & person
              history automatically.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleQuickPay} className="space-y-3.5 p-5 pt-4">
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                size="sm"
                variant={payDirection === "out" ? "default" : "outline"}
                onClick={() => setPayDirection("out")}
              >
                <ArrowUpRight className="h-3.5 w-3.5" />
                Money Out
              </Button>
              <Button
                type="button"
                size="sm"
                variant={payDirection === "in" ? "default" : "outline"}
                onClick={() => setPayDirection("in")}
              >
                <ArrowDownLeft className="h-3.5 w-3.5" />
                Money In
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Amount (₹) *
                </label>
                <Input
                  type="number"
                  min="1"
                  step="0.01"
                  required
                  autoFocus
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Date *
                </label>
                <Input
                  type="date"
                  required
                  value={payDate}
                  onChange={(e) => setPayDate(e.target.value)}
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                Purpose *
              </label>
              <Input
                required
                value={payPurpose}
                onChange={(e) => setPayPurpose(e.target.value)}
                placeholder="e.g. Construction material or invoice settlement"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Method
                </label>
                <select
                  value={payMethod}
                  onChange={(e) =>
                    setPayMethod(e.target.value as PaymentMethod)
                  }
                  className={SELECT_CONTROL_CLASS}
                >
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {m.replace("_", " ").toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  UPI / Bank Reference
                </label>
                <Input
                  value={payReference}
                  onChange={(e) => setPayReference(e.target.value)}
                  placeholder="Optional UTR #"
                />
              </div>
            </div>
            {r2Configured && (
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Payment Proof (optional)
                </label>
                <input
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png,.webp,.heic"
                  onChange={(e) => setPayProof(e.target.files?.[0] ?? null)}
                  className="block w-full text-xs text-[var(--muted-foreground)] file:mr-2 file:rounded-[10px] file:border file:border-[var(--border)] file:bg-[var(--surface-subtle)] file:px-2.5 file:py-1.5 file:text-xs file:font-medium file:text-[var(--foreground)]"
                />
              </div>
            )}
            {payError && (
              <p className="rounded-[12px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                {payError}
              </p>
            )}
            <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setPayTarget(null)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={paySaving}>
                {paySaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save Transaction
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

