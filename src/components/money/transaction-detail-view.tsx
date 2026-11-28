"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Download,
  Eye,
  FileDown,
  FileText,
  ImagePlus,
  Loader2,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspace } from "@/context/workspace-context";
import {
  deleteTransactionAction,
  deleteTransactionDocumentAction,
  updateTransactionAction,
} from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { formatCurrency } from "@/lib/format";
import {
  isProofImageMimeOrFileName,
  validateVoucherProofImageFile,
} from "@/lib/r2/proof-validation";
import { uploadDocumentToR2Client } from "@/lib/r2/upload-proof-client";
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
  WorkspaceVoucherBranding,
} from "@/types/workspace";

const PaymentVoucherDialog = dynamic(
  () =>
    import("@/components/money/payment-voucher-dialog").then(
      (mod) => mod.PaymentVoucherDialog,
    ),
  { ssr: false },
);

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
  voucherBrandingByWorkspace = {},
}: {
  transaction: TransactionRecord;
  auditLogs: AuditLogItem[];
  documents: DocumentMetadataRecord[];
  voucherBrandingByWorkspace?: Record<string, WorkspaceVoucherBranding>;
}) {
  const router = useRouter();
  const { r2Configured } = useWorkspace();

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

  // Payment Voucher & Proof Management
  const [voucherOpen, setVoucherOpen] = React.useState(false);
  const [proofUploading, setProofUploading] = React.useState(false);
  const [proofMsg, setProofMsg] = React.useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [removingDocId, setRemovingDocId] = React.useState<string | null>(null);
  const [previewDoc, setPreviewDoc] =
    React.useState<DocumentMetadataRecord | null>(null);

  const isMoneyOut = transaction.direction === "out";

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
      invalidateModulesForDomain("document");
      router.push("/money");
      router.refresh();
    } else {
      setMessage(res.message ?? "Unable to delete.");
    }
  }

  async function handleAttachProof(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length === 0) return;

    setProofMsg(null);
    for (const file of files) {
      const check = validateVoucherProofImageFile(file);
      if (!check.ok) {
        setProofMsg({
          type: "error",
          text: check.error ?? "Unsupported proof file.",
        });
        return;
      }
    }

    if (!r2Configured) {
      setProofMsg({
        type: "error",
        text: "Persistent Cloudflare R2 storage is not configured yet. Use 'Generate Payment Voucher' to attach temporary proof images directly to your PDF export without storing them permanently.",
      });
      return;
    }

    setProofUploading(true);
    const uploadedCount = { ok: 0 };
    const failures: string[] = [];

    for (const file of files) {
      const up = await uploadDocumentToR2Client({
        workspaceId: transaction.workspaceId,
        category: "payment_proofs",
        title: `Payment Proof: ${transaction.purpose}`,
        file,
        personId: transaction.personId,
        transactionId: transaction.id,
        projectId: transaction.projectId,
      });
      if (up.ok) {
        uploadedCount.ok += 1;
      } else {
        failures.push(`${file.name}: ${up.error ?? "upload failed"}`);
      }
    }

    setProofUploading(false);
    if (uploadedCount.ok > 0) {
      invalidateModulesForDomain("document");
      invalidateModulesForDomain("transaction");
      router.refresh();
    }
    if (failures.length > 0) {
      setProofMsg({
        type: "error",
        text: `Some proof uploads failed (${failures.join("; ")}). The saved transaction remains intact.`,
      });
    } else if (uploadedCount.ok > 0) {
      setProofMsg({
        type: "success",
        text: `${uploadedCount.ok} payment proof image${uploadedCount.ok === 1 ? "" : "s"} attached.`,
      });
    }
  }

  async function handleRemoveProof(doc: DocumentMetadataRecord) {
    if (removingDocId) return;
    setRemovingDocId(doc.id);
    setProofMsg(null);
    const res = await deleteTransactionDocumentAction(
      doc.id,
      transaction.workspaceId,
    );
    setRemovingDocId(null);
    if (res.status === "error") {
      setProofMsg({
        type: "error",
        text: res.message ?? "Unable to remove attachment.",
      });
      return;
    }
    invalidateModulesForDomain("document");
    invalidateModulesForDomain("transaction");
    setProofMsg({ type: "success", text: "Attachment moved to Recycle Bin." });
    router.refresh();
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

        <div className="flex flex-wrap items-center gap-2.5">
          {isMoneyOut && (
            <Button
              type="button"
              size="sm"
              onClick={() => setVoucherOpen(true)}
            >
              <FileDown className="h-4 w-4" />
              Generate Payment Voucher
            </Button>
          )}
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
                    Move to Recycle Bin
                  </Button>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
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
                      Confirm Move to Bin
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
              <div className="flex items-center justify-between gap-2">
                <CardTitle>Links &amp; Payment Proof</CardTitle>
                {isMoneyOut && (
                  <label className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[11px] font-medium text-[var(--foreground)] hover:bg-[var(--surface-subtle)]">
                    {proofUploading ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <ImagePlus className="h-3 w-3" />
                    )}
                    Attach Proof
                    <input
                      type="file"
                      multiple
                      accept=".jpg,.jpeg,.png,.webp"
                      disabled={proofUploading}
                      onChange={handleAttachProof}
                      className="sr-only"
                    />
                  </label>
                )}
              </div>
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

              <div className="pt-2 border-t border-[var(--border)] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-[var(--foreground)]">
                    Attached Evidence ({documents.length})
                  </span>
                  {isMoneyOut && (
                    <button
                      type="button"
                      onClick={() => setVoucherOpen(true)}
                      className="text-[11px] font-medium text-[var(--net-text)] hover:underline cursor-pointer"
                    >
                      Voucher PDF
                    </button>
                  )}
                </div>

                {!r2Configured && isMoneyOut && (
                  <p className="rounded-xl border border-[var(--pending-border)] bg-[var(--pending-bg)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--pending-text)]">
                    Private document storage is not configured yet. To attach proof images onto Page 2 of an exported PDF right now, click{" "}
                    <strong>Generate Payment Voucher</strong>.
                  </p>
                )}

                {proofMsg && (
                  <p
                    className={
                      proofMsg.type === "error"
                        ? "rounded-xl border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-2.5 py-2 text-[11px] text-[var(--money-out-text)]"
                        : "rounded-xl border border-[var(--money-in-border)] bg-[var(--money-in-bg)] px-2.5 py-2 text-[11px] text-[var(--money-in-text)]"
                    }
                  >
                    {proofMsg.text}
                  </p>
                )}

                {documents.length === 0 ? (
                  <p className="text-[var(--muted-foreground)]">
                    No proof files stored on this transaction yet.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {documents.map((d) => {
                      const isImg = isProofImageMimeOrFileName(
                        d.mimeType,
                        d.fileName,
                      );
                      return (
                        <div
                          key={d.id}
                          className="flex items-center justify-between gap-2 rounded-[12px] border border-[var(--border)] bg-[var(--surface-subtle)]/70 p-2"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            {isImg && r2Configured ? (
                              /* eslint-disable-next-line @next/next/no-img-element */
                              <img
                                src={`/api/documents/${d.id}/content`}
                                alt={d.title}
                                className="h-11 w-11 shrink-0 rounded-lg border border-[var(--border)] bg-white object-contain"
                              />
                            ) : (
                              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)]">
                                <FileText className="h-4 w-4" />
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="truncate font-medium text-[var(--foreground)]">
                                {d.title}
                              </div>
                              <div className="truncate text-[10px] text-[var(--muted-foreground)]">
                                {d.fileName}
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            {r2Configured && (
                              <button
                                type="button"
                                title={isImg ? "Preview image" : "Open document"}
                                onClick={() => {
                                  if (isImg) {
                                    setPreviewDoc(d);
                                  } else {
                                    window.open(
                                      `/api/documents/${d.id}/content`,
                                      "_blank",
                                      "noopener,noreferrer",
                                    );
                                  }
                                }}
                                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] hover:bg-[var(--surface-subtle)] cursor-pointer"
                              >
                                <Eye className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              title="Remove attachment"
                              disabled={removingDocId === d.id}
                              onClick={() => handleRemoveProof(d)}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)] hover:text-[var(--money-out-text)] cursor-pointer disabled:opacity-50"
                            >
                              {removingDocId === d.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
              <CardTitle>Audit History</CardTitle>
              <Link
                href="/activity"
                className="text-[11px] font-medium text-[var(--net-text)] hover:underline"
              >
                Full Activity Log
              </Link>
            </CardHeader>
            <CardContent className="pt-3 space-y-2.5 text-xs">
              {auditLogs.length === 0 ? (
                <p className="text-[var(--muted-foreground)]">No audit entries yet.</p>
              ) : (
                auditLogs.map((a) => (
                  <div
                    key={a.id}
                    className="border-b border-[var(--border)] pb-2.5 last:border-0 last:pb-0 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[var(--foreground)]">
                        {a.actionLabel}
                      </span>
                      <span className="text-[10px] text-[var(--muted-foreground)]">
                        {a.actorDisplayName}
                      </span>
                    </div>
                    <div className="text-[11px] text-[var(--muted-foreground)]">
                      {formatTimestamp(a.createdAt)}
                    </div>
                    {a.changes.length > 0 && (
                      <div className="mt-1 space-y-1 rounded-lg bg-[var(--surface-subtle)] p-2 text-[11px]">
                        {a.changes.map((c) => (
                          <div key={c.field} className="flex flex-wrap gap-1">
                            <span className="font-medium text-[var(--foreground)]">
                              {c.label}:
                            </span>
                            <span className="text-[var(--muted-foreground)] line-through">
                              {c.previous ?? "—"}
                            </span>
                            <span className="text-[var(--muted-foreground)]">→</span>
                            <span className="font-medium text-[var(--foreground)]">
                              {c.next ?? "—"}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Proof Lightbox Preview */}
      <Dialog
        open={Boolean(previewDoc)}
        onOpenChange={(open) => {
          if (!open) setPreviewDoc(null);
        }}
      >
        <DialogContent className="max-w-3xl">
          <DialogHeader className="border-b border-[var(--border)] pb-3">
            <DialogTitle className="truncate">
              {previewDoc?.title || previewDoc?.fileName}
            </DialogTitle>
          </DialogHeader>
          {previewDoc && (
            <div className="p-4 space-y-3">
              <div className="flex max-h-[70dvh] items-center justify-center overflow-auto rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`/api/documents/${previewDoc.id}/content`}
                  alt={previewDoc.title}
                  className="max-h-[65dvh] w-auto object-contain"
                />
              </div>
              <div className="flex justify-end gap-2">
                <a
                  href={`/api/documents/${previewDoc.id}/content`}
                  download={previewDoc.fileName}
                  className="inline-flex h-8 items-center gap-1.5 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--surface-subtle)]"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download Original
                </a>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Payment Voucher Modal */}
      {isMoneyOut && voucherOpen && (
        <PaymentVoucherDialog
          open={voucherOpen}
          onClose={() => setVoucherOpen(false)}
          transaction={transaction}
          savedDocuments={documents}
          initialBrandingByWorkspace={voucherBrandingByWorkspace}
        />
      )}
    </div>
  );
}
