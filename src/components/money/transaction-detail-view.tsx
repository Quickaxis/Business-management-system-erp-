"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Loader2, Trash2 } from "lucide-react";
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
import { Textarea } from "@/components/ui/textarea";
import {
  deleteTransactionAction,
  updateTransactionAction,
} from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { formatCurrency } from "@/lib/format";
import {
  getTransactionStatusBadgeVariant,
  SELECT_CONTROL_CLASS,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import {
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
} from "@/lib/validation/business-constants";
import type {
  AuditLogItem,
  DocumentMetadataRecord,
  PaymentMethod,
  PaymentStatus,
  TransactionRecord,
} from "@/types/workspace";

function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

export function TransactionDetailView({
  transaction,
  auditLogs,
  documents,
}: {
  transaction: TransactionRecord;
  auditLogs: AuditLogItem[];
  documents: DocumentMetadataRecord[];
}) {
  const router = useRouter();
  const [purpose, setPurpose] = React.useState(transaction.purpose);
  const [category, setCategory] = React.useState(transaction.category);
  const [method, setMethod] = React.useState<PaymentMethod>(
    transaction.paymentMethod,
  );
  const [status, setStatus] = React.useState<PaymentStatus>(transaction.status);
  const [referenceNumber, setReferenceNumber] = React.useState(
    transaction.referenceNumber ?? "",
  );
  const [txDate, setTxDate] = React.useState(
    transaction.transactionDate.slice(0, 10),
  );
  const [notes, setNotes] = React.useState(transaction.notes ?? "");
  const [saving, setSaving] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    const res = await updateTransactionAction({
      transactionId: transaction.id,
      workspaceId: transaction.workspaceId,
      purpose,
      category,
      paymentMethod: method,
      status,
      referenceNumber,
      transactionDate: txDate,
      notes,
    });
    setSaving(false);
    setMessage(res.message ?? null);
    if (res.status === "success") {
      invalidateModulesForDomain("transaction");
      router.refresh();
    }
  }

  async function handleDelete() {
    setDeleting(true);
    const res = await deleteTransactionAction(
      transaction.id,
      transaction.workspaceId,
    );
    setDeleting(false);
    if (res.status === "success") {
      invalidateModulesForDomain("transaction");
      router.push("/money");
      router.refresh();
    } else {
      setMessage(res.message ?? "Unable to delete.");
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <Link
            href="/money"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Money Ledger
          </Link>
          <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
              {transaction.purpose}
            </h1>
            <Badge variant="outline">{transaction.workspaceName}</Badge>
            <Badge
              variant={
                transaction.direction === "in" ? "positive" : "negative"
              }
            >
              {transaction.direction === "in" ? "Money In" : "Money Out"}
            </Badge>
            <Badge variant={getTransactionStatusBadgeVariant(status)}>
              {status.replace("_", " ")}
            </Badge>
          </div>
        </div>

        <div
          className={cn(
            "rounded-2xl border px-4 py-2 text-2xl font-semibold tabular-nums",
            transaction.direction === "in"
              ? "border-[var(--money-in-border)] bg-[var(--money-in-bg)] text-[var(--money-in-text)]"
              : "border-[var(--money-out-border)] bg-[var(--money-out-bg)] text-[var(--money-out-text)]",
          )}
        >
          {transaction.direction === "in" ? "+" : "-"}
          {formatCurrency(transaction.amount)}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="border-b border-[var(--border)] pb-3">
            <CardTitle>Transaction Details</CardTitle>
            <CardDescription>
              Edit permitted metadata; updates append to audit history.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4">
            <form onSubmit={handleSave} className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                    Purpose
                  </label>
                  <Input
                    required
                    value={purpose}
                    onChange={(e) => setPurpose(e.target.value)}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                    Category
                  </label>
                  <Input
                    required
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                    Method
                  </label>
                  <select
                    value={method}
                    onChange={(e) =>
                      setMethod(e.target.value as PaymentMethod)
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
                    Status
                  </label>
                  <select
                    value={status}
                    onChange={(e) => setStatus(e.target.value as PaymentStatus)}
                    className={SELECT_CONTROL_CLASS}
                  >
                    {PAYMENT_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s.replace("_", " ")}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                    Date
                  </label>
                  <Input
                    type="date"
                    value={txDate}
                    onChange={(e) => setTxDate(e.target.value)}
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Reference Number
                </label>
                <Input
                  value={referenceNumber}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                  placeholder="Enter transaction reference"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Notes
                </label>
                <Textarea
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>

              {message && (
                <p className="rounded-[12px] border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 text-xs text-[var(--foreground)]">
                  {message}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
                {!confirmDelete ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setConfirmDelete(true)}
                  >
                    <Trash2 className="h-3.5 w-3.5 text-[var(--money-out-accent)]" />
                    Delete
                  </Button>
                ) : (
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      disabled={deleting}
                      onClick={handleDelete}
                    >
                      {deleting && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      )}
                      Confirm Delete
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setConfirmDelete(false)}
                    >
                      Cancel
                    </Button>
                  </div>
                )}

                <Button type="submit" size="sm" disabled={saving}>
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Save Changes
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader className="border-b border-[var(--border)] pb-3">
              <CardTitle>Links & Evidence</CardTitle>
            </CardHeader>
            <CardContent className="pt-4 space-y-2.5 text-xs">
              <div className="flex justify-between">
                <span className="text-[var(--muted-foreground)]">Workspace</span>
                <span className="font-medium text-[var(--foreground)]">
                  {transaction.workspaceName}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--muted-foreground)]">Person</span>
                {transaction.personId ? (
                  <Link
                    href={`/people/${transaction.personId}`}
                    className="font-medium text-[var(--net-text)] hover:underline"
                  >
                    {transaction.personName}
                  </Link>
                ) : (
                  <span className="text-[var(--muted-foreground)]">Unlinked</span>
                )}
              </div>
              {transaction.projectName && (
                <div className="flex justify-between">
                  <span className="text-[var(--muted-foreground)]">Project</span>
                  <span className="font-medium text-[var(--foreground)]">
                    {transaction.projectName}
                  </span>
                </div>
              )}
              <div className="pt-2 border-t border-[var(--border)]">
                <div className="font-medium text-[var(--foreground)] mb-1.5">
                  Attached Evidence
                </div>
                {documents.length === 0 ? (
                  <p className="text-[var(--muted-foreground)]">
                    No proof files attached yet.
                  </p>
                ) : (
                  documents.map((d) => (
                    <div
                      key={d.id}
                      className="rounded-[10px] border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-[var(--foreground)]"
                    >
                      {d.title}
                    </div>
                  ))
                )}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="border-b border-[var(--border)] pb-3">
              <CardTitle>Audit History</CardTitle>
            </CardHeader>
            <CardContent className="pt-3 space-y-2.5 text-xs">
              {auditLogs.length === 0 ? (
                <p className="text-[var(--muted-foreground)]">No audit entries yet.</p>
              ) : (
                auditLogs.map((a) => (
                  <div
                    key={a.id}
                    className="border-b border-[var(--border)] pb-2 last:border-0 last:pb-0"
                  >
                    <div className="font-medium text-[var(--foreground)]">{a.action}</div>
                    <div className="text-[11px] text-[var(--muted-foreground)]">
                      {formatTimestamp(a.createdAt)}
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

