"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  Building2,
  ChevronDown,
  ChevronUp,
  Download,
  Edit3,
  Eye,
  FileDown,
  FileText,
  ImagePlus,
  Loader2,
  Share2,
  Trash2,
  User,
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
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspace } from "@/context/workspace-context";
import { resolveTransactionDisplay } from "@/lib/finance/transaction-display";
import {
  deleteTransactionAction,
  deleteTransactionDocumentAction,
  updateTransactionAction,
} from "@/lib/actions/business-actions";
import {
  ProjectSelectorField,
  type ProjectOption,
} from "@/components/projects/project-selector-field";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import {
  formatPaymentDateOnly,
  formatPaymentDateTime,
  parsePaymentDateTime,
  toIstDateInputValue,
} from "@/lib/date/payment-datetime";
import { shareFileWithSystemSheet } from "@/lib/documents/share-utils";
import {
  amountToIndianWords,
  resolveVoucherIdentity,
} from "@/lib/finance/voucher";
import { buildBrandedTransactionPdf } from "@/lib/finance/voucher-client-builder";
import {
  downloadPdfBytes,
  normalizeProofBlobToPdfImage,
} from "@/lib/finance/voucher-image-client";
import type { VoucherProofImageInput } from "@/lib/finance/voucher-pdf";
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

function formatStatusLabel(status: PaymentStatus): string {
  if (status === "pending") return "Pending";
  if (status === "proof_attached" || status === "recorded") return "Recorded";
  return "Recorded";
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "BO";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ""}${parts[1][0] ?? ""}`.toUpperCase();
}

interface ParsedNoteMetadata {
  ownAccount: string | null;
  appName: string | null;
  bankName: string | null;
  partyUpi: string | null;
  txnId: string | null;
  remainingNotes: string | null;
}

function parseStructuredMetadataFromNotes(
  notes: string | null | undefined,
): ParsedNoteMetadata {
  if (!notes?.trim()) {
    return {
      ownAccount: null,
      appName: null,
      bankName: null,
      partyUpi: null,
      txnId: null,
      remainingNotes: null,
    };
  }
  const segments = notes
    .split(/\s*·\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  let ownAccount: string | null = null;
  let appName: string | null = null;
  let bankName: string | null = null;
  let partyUpi: string | null = null;
  let txnId: string | null = null;
  const leftover: string[] = [];

  for (const seg of segments) {
    if (/^Own account:\s*/i.test(seg)) {
      ownAccount = seg.replace(/^Own account:\s*/i, "").trim();
    } else if (/^App:\s*/i.test(seg)) {
      appName = seg.replace(/^App:\s*/i, "").trim();
    } else if (/^Bank:\s*/i.test(seg)) {
      bankName = seg.replace(/^Bank:\s*/i, "").trim();
    } else if (/^Party UPI:\s*/i.test(seg)) {
      partyUpi = seg.replace(/^Party UPI:\s*/i, "").trim();
    } else if (/^Txn ID:\s*/i.test(seg)) {
      txnId = seg.replace(/^Txn ID:\s*/i, "").trim();
    } else if (/^Time:\s*/i.test(seg)) {
      // Time is surfaced via parsePaymentDateTime
    } else {
      leftover.push(seg);
    }
  }

  return {
    ownAccount,
    appName,
    bankName,
    partyUpi,
    txnId,
    remainingNotes: leftover.length > 0 ? leftover.join(" · ") : null,
  };
}

export function TransactionDetailView({
  transaction,
  auditLogs,
  documents,
  voucherBrandingByWorkspace = {},
  projects = [],
}: {
  transaction: TransactionRecord;
  auditLogs: AuditLogItem[];
  documents: DocumentMetadataRecord[];
  voucherBrandingByWorkspace?: Record<string, WorkspaceVoucherBranding>;
  projects?: ProjectOption[];
}) {
  const router = useRouter();
  const { user, workspaces, r2Configured } = useWorkspace();

  const [isEditing, setIsEditing] = React.useState(false);
  const [purpose, setPurpose] = React.useState(transaction.purpose);
  const [category, setCategory] = React.useState(transaction.category);
  const [method, setMethod] = React.useState<PaymentMethod>(
    transaction.paymentMethod,
  );
  const [status, setStatus] = React.useState<PaymentStatus>(transaction.status);
  const [referenceNumber, setReferenceNumber] = React.useState(
    transaction.referenceNumber ?? "",
  );
  const [txDate, setTxDate] = React.useState(() =>
    toIstDateInputValue(transaction.transactionDate),
  );
  const [editProjectId, setEditProjectId] = React.useState(
    transaction.projectId ?? "",
  );
  const [notes, setNotes] = React.useState(transaction.notes ?? "");
  const [saving, setSaving] = React.useState(false);
  const [message, setMessage] = React.useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);

  const [voucherOpen, setVoucherOpen] = React.useState(false);
  const [sharingPdf, setSharingPdf] = React.useState(false);
  const [proofUploading, setProofUploading] = React.useState(false);
  const [proofMsg, setProofMsg] = React.useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [removingDocId, setRemovingDocId] = React.useState<string | null>(null);
  const [previewDoc, setPreviewDoc] =
    React.useState<DocumentMetadataRecord | null>(null);
  const [showAllAudit, setShowAllAudit] = React.useState(false);
  const [showPaymentDetails, setShowPaymentDetails] = React.useState(true);

  const isMoneyOut = transaction.direction === "out";
  const parsedDateTime = parsePaymentDateTime(
    transaction.transactionDate,
    transaction.notes,
  );
  const noteMeta = React.useMemo(
    () => parseStructuredMetadataFromNotes(transaction.notes),
    [transaction.notes],
  );

  // Resolve issuer strictly from the transaction's own saved workspace
  const txWorkspace = React.useMemo(
    () => workspaces.find((w) => w.id === transaction.workspaceId) ?? null,
    [workspaces, transaction.workspaceId],
  );
  const resolvedIdentity = React.useMemo(
    () =>
      resolveVoucherIdentity({
        mode: transaction.workspaceKind === "company" ? "company" : "personal",
        companyWorkspace:
          transaction.workspaceKind === "company" ? txWorkspace : null,
        branding: voucherBrandingByWorkspace[transaction.workspaceId] ?? null,
        ownerFullName: user.fullName,
        ownerEmail: user.email,
      }),
    [
      transaction.workspaceId,
      transaction.workspaceKind,
      txWorkspace,
      voucherBrandingByWorkspace,
      user.fullName,
      user.email,
    ],
  );

  const editDirty =
    purpose !== transaction.purpose ||
    category !== transaction.category ||
    method !== transaction.paymentMethod ||
    status !== transaction.status ||
    referenceNumber !== (transaction.referenceNumber ?? "") ||
    txDate !== toIstDateInputValue(transaction.transactionDate) ||
    notes !== (transaction.notes ?? "");

  function handleCancelEdit() {
    if (
      editDirty &&
      typeof window !== "undefined" &&
      !window.confirm("Discard unsaved edits to this transaction?")
    ) {
      return;
    }
    setPurpose(transaction.purpose);
    setCategory(transaction.category);
    setMethod(transaction.paymentMethod);
    setStatus(transaction.status);
    setReferenceNumber(transaction.referenceNumber ?? "");
    setTxDate(toIstDateInputValue(transaction.transactionDate));
    setEditProjectId(transaction.projectId ?? "");
    setNotes(transaction.notes ?? "");
    setMessage(null);
    setIsEditing(false);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setMessage(null);

    // Preserve IST time component if user did not change calendar date and time was set
    const origYmd = toIstDateInputValue(transaction.transactionDate);
    const submitDate =
      txDate === origYmd && parsedDateTime.time24
        ? `${txDate}T${parsedDateTime.time24}:00+05:30`
        : txDate;

    const res = await updateTransactionAction({
      transactionId: transaction.id,
      workspaceId: transaction.workspaceId,
      purpose,
      category,
      paymentMethod: method,
      status,
      referenceNumber,
      transactionDate: submitDate,
      projectId: editProjectId || null,
      notes,
    });
    setSaving(false);
    if (res.status === "success") {
      setMessage({
        type: "success",
        text: res.message ?? "Transaction updated.",
      });
      setIsEditing(false);
      invalidateModulesForDomain("transaction");
      router.refresh();
    } else {
      setMessage({
        type: "error",
        text: res.message ?? "Unable to update transaction.",
      });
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
      setMessage({
        type: "error",
        text: res.message ?? "Unable to delete.",
      });
    }
  }

  async function handleShareDocument() {
    if (sharingPdf) return;
    setSharingPdf(true);
    setMessage(null);
    try {
      const proofImages: VoucherProofImageInput[] = [];
      for (const doc of documents) {
        if (!isProofImageMimeOrFileName(doc.mimeType, doc.fileName)) continue;
        if (!r2Configured) {
          throw new Error(
            `Storage is unavailable to retrieve proof "${doc.title || doc.fileName}".`,
          );
        }
        const res = await fetch(
          `/api/documents/${encodeURIComponent(doc.id)}/content`,
          { cache: "no-store" },
        );
        if (!res.ok) {
          throw new Error(
            `Could not retrieve original payment proof "${doc.title || doc.fileName}" (HTTP ${res.status}).`,
          );
        }
        const blob = await res.blob();
        if (blob.size === 0) {
          throw new Error(
            `Retrieved empty payment proof "${doc.title || doc.fileName}".`,
          );
        }
        proofImages.push(
          await normalizeProofBlobToPdfImage({
            blob,
            fileName: doc.fileName,
            title: doc.title,
          }),
        );
      }

      const out = await buildBrandedTransactionPdf({
        transaction,
        workspaces,
        user,
        brandingOverride:
          voucherBrandingByWorkspace[transaction.workspaceId] ?? null,
        proofImages: proofImages.length > 0 ? proofImages : undefined,
      });

      const shareRes = await shareFileWithSystemSheet({
        file: out.file,
        title: out.fileName,
        text: `${out.label} ${out.documentNumber}`,
      });
      if (!shareRes.ok && shareRes.method === "unsupported") {
        downloadPdfBytes(out.bytes, out.fileName);
        setMessage({
          type: "success",
          text: `Browser direct file sharing is unavailable here; downloaded ${out.fileName}.`,
        });
      }
    } catch (err) {
      setMessage({
        type: "error",
        text: err instanceof Error ? err.message : "Unable to share document.",
      });
    } finally {
      setSharingPdf(false);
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
        text: "Persistent cloud storage is not configured yet. Use 'Generate Payment Voucher / Receipt' to attach temporary proof images directly to your PDF export.",
      });
      return;
    }

    setProofUploading(true);
    let okCount = 0;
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
        okCount += 1;
      } else {
        failures.push(`${file.name}: ${up.error ?? "upload failed"}`);
      }
    }

    setProofUploading(false);
    if (okCount > 0) {
      invalidateModulesForDomain("document");
      invalidateModulesForDomain("transaction");
      router.refresh();
    }
    if (failures.length > 0) {
      setProofMsg({
        type: "error",
        text: `Some proof uploads failed (${failures.join("; ")}).`,
      });
    } else if (okCount > 0) {
      setProofMsg({
        type: "success",
        text: `${okCount} payment proof image${okCount === 1 ? "" : "s"} attached.`,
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

  const txDisplay = React.useMemo(
    () => resolveTransactionDisplay(transaction),
    [transaction],
  );
  const counterpartyLabel =
    txDisplay.counterpartyName ||
    (isMoneyOut ? "Beneficiary Not Specified" : "Payer Not Specified");

  const particularItems: { label: string; value: string }[] = [
    {
      label: "Payment Method",
      value: transaction.paymentMethod.replace(/_/g, " ").toUpperCase(),
    },
    ...(txDisplay.counterpartyPhone
      ? [{ label: "Contact Phone", value: txDisplay.counterpartyPhone }]
      : []),
    ...(noteMeta.appName
      ? [{ label: "UPI Application", value: noteMeta.appName }]
      : []),
    ...(noteMeta.bankName
      ? [{ label: "Bank Name", value: noteMeta.bankName }]
      : []),
    ...(transaction.referenceNumber?.trim()
      ? [
          {
            label: "UTR / Bank Reference",
            value: transaction.referenceNumber.trim(),
          },
        ]
      : []),
    ...(noteMeta.txnId &&
    noteMeta.txnId !== transaction.referenceNumber?.trim()
      ? [{ label: "Transaction ID", value: noteMeta.txnId }]
      : []),
    ...(noteMeta.partyUpi
      ? [
          {
            label: isMoneyOut ? "Receiver UPI ID" : "Sender UPI ID",
            value: noteMeta.partyUpi,
          },
        ]
      : []),
    ...(noteMeta.ownAccount
      ? [{ label: "Bank Account Info", value: noteMeta.ownAccount }]
      : []),
    { label: "Payment Date", value: parsedDateTime.dateLabel },
    ...(parsedDateTime.timeLabel
      ? [{ label: "Payment Time", value: parsedDateTime.timeLabel }]
      : []),
    ...(txDisplay.categoryLabel
      ? [{ label: "Purpose / Category", value: txDisplay.categoryLabel }]
      : []),
    ...(txDisplay.purposeLabel &&
    txDisplay.purposeLabel !== txDisplay.categoryLabel
      ? [{ label: "Description", value: txDisplay.purposeLabel }]
      : []),
    ...(transaction.projectName?.trim()
      ? [{ label: "Related Project", value: transaction.projectName.trim() }]
      : []),
    {
      label: "Workspace",
      value: `${transaction.workspaceName} (${
        transaction.workspaceKind === "personal" ? "Personal" : "Company"
      })`,
    },
    ...(resolveTransactionDisplay({
      direction: transaction.direction,
      notes: noteMeta.remainingNotes,
    }).cleanedNotes
      ? [
          {
            label: "Notes",
            value: resolveTransactionDisplay({
              direction: transaction.direction,
              notes: noteMeta.remainingNotes,
            }).cleanedNotes!,
          },
        ]
      : []),
  ];

  const visibleAuditLogs = showAllAudit ? auditLogs : auditLogs.slice(0, 5);

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      {/* A. RECEIPT HEADER & AMOUNT HERO */}
      <Card className="overflow-hidden">
        <CardContent className="p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
            <Link
              href="/money"
              className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 -ml-2 text-xs font-medium text-[var(--muted-foreground)] transition-colors hover:bg-[var(--surface-subtle)] hover:text-[var(--foreground)]"
            >
              <ArrowLeft className="h-4 w-4" />
              Back to Money
            </Link>

            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={sharingPdf}
                onClick={() => void handleShareDocument()}
              >
                {sharingPdf ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Share2 className="h-3.5 w-3.5" />
                )}
                Share
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setIsEditing(true)}
              >
                <Edit3 className="h-3.5 w-3.5" />
                Edit
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => setVoucherOpen(true)}
              >
                <FileDown className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">
                  {isMoneyOut
                    ? "Generate Payment Voucher"
                    : "Generate Payment Receipt"}
                </span>
                <span className="sm:hidden">Receipt PDF</span>
              </Button>
              {!confirmDelete ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setConfirmDelete(true)}
                  aria-label="Delete transaction"
                  className="text-[var(--money-out-text)] hover:text-[var(--money-out-text)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              ) : (
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="danger"
                    disabled={deleting}
                    onClick={() => void handleDelete()}
                  >
                    {deleting ? "Deleting..." : "Confirm Delete"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setConfirmDelete(false)}
                  >
                    Cancel
                  </Button>
                </div>
              )}
            </div>
          </div>

          <div className="mt-4 space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant={isMoneyOut ? "negative" : "positive"}
                className="gap-1"
              >
                {isMoneyOut ? (
                  <ArrowUpRight className="h-3 w-3" />
                ) : (
                  <ArrowDownLeft className="h-3 w-3" />
                )}
                {isMoneyOut ? "Money Out" : "Money In"}
              </Badge>
              <Badge variant={getTransactionStatusBadgeVariant(transaction.status)}>
                {formatStatusLabel(transaction.status)}
              </Badge>
              <Badge variant="outline">
                {transaction.workspaceKind === "personal"
                  ? "General (Personal)"
                  : transaction.workspaceName}
              </Badge>
            </div>

            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <span
                className={cn(
                  "text-3xl sm:text-4xl font-bold tabular-nums tracking-tight",
                  isMoneyOut
                    ? "text-[var(--money-out-text)]"
                    : "text-[var(--money-in-text)]",
                )}
              >
                {isMoneyOut ? "-" : "+"}
                {formatCurrency(transaction.amount)}
              </span>
              <span className="text-xs text-[var(--muted-foreground)]">
                {parsedDateTime.dateTimeLabel}
              </span>
            </div>

            <h1 className="text-base sm:text-lg font-semibold tracking-[-0.01em] text-[var(--foreground)]">
              {transaction.purpose}
            </h1>
            <p className="text-xs text-[var(--muted-foreground)]">
              {amountToIndianWords(transaction.amount)}
            </p>
          </div>

          {message && (
            <p
              className={cn(
                "mt-4 rounded-[12px] border px-3 py-2 text-xs",
                message.type === "error"
                  ? "border-[var(--money-out-border)] bg-[var(--money-out-bg)] text-[var(--money-out-text)]"
                  : "border-[var(--money-in-border)] bg-[var(--money-in-bg)] text-[var(--money-in-text)]",
              )}
            >
              {message.text}
            </p>
          )}
        </CardContent>
      </Card>

      {/* B. PAYMENT PARTIES (Two Separated Cards) */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card>
          <CardContent className="p-4 sm:p-5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
              {isMoneyOut ? "Paid By" : "Received By"}
            </div>
            <div className="mt-2.5 flex items-center gap-3">
              {resolvedIdentity.mode === "company" &&
              resolvedIdentity.logoDataUrl ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={resolvedIdentity.logoDataUrl}
                  alt={resolvedIdentity.headerTitle}
                  className="h-11 w-11 shrink-0 rounded-xl border border-[var(--border)] bg-white object-contain p-1"
                />
              ) : (
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] text-xs font-bold text-[var(--foreground)]">
                  {getInitials(resolvedIdentity.headerTitle)}
                </div>
              )}
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-base font-semibold text-[var(--foreground)]">
                    {resolvedIdentity.headerTitle}
                  </span>
                  <Badge
                    variant={
                      resolvedIdentity.mode === "company" ? "yellow" : "info"
                    }
                    className="text-[10px]"
                  >
                    {resolvedIdentity.mode === "company" ? (
                      <Building2 className="h-3 w-3" />
                    ) : (
                      <User className="h-3 w-3" />
                    )}
                    {resolvedIdentity.mode === "company"
                      ? "Company"
                      : "Personal"}
                  </Badge>
                </div>
                {resolvedIdentity.subtitle && (
                  <p className="text-xs text-[var(--muted-foreground)]">
                    {resolvedIdentity.subtitle}
                  </p>
                )}
                {noteMeta.ownAccount && (
                  <p className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                    Account: {noteMeta.ownAccount}
                  </p>
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4 sm:p-5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
              {isMoneyOut ? "Paid To" : "Received From"}
            </div>
            <div className="mt-2.5 flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] text-xs font-bold text-[var(--foreground)]">
                {getInitials(counterpartyLabel)}
              </div>
              <div className="min-w-0">
                {transaction.personId ? (
                  <Link
                    href={`/people/${transaction.personId}`}
                    className="truncate text-base font-semibold text-[var(--foreground)] hover:text-[var(--net-text)] hover:underline"
                  >
                    {counterpartyLabel}
                  </Link>
                ) : (
                  <div className="truncate text-base font-semibold text-[var(--foreground)]">
                    {counterpartyLabel}
                  </div>
                )}
                <p className="text-xs text-[var(--muted-foreground)]">
                  {isMoneyOut
                    ? "Counterparty / Beneficiary"
                    : "Counterparty / Payer"}
                </p>
                {noteMeta.partyUpi && (
                  <p className="mt-0.5 text-[11px] font-mono text-[var(--muted-foreground)]">
                    {noteMeta.partyUpi}
                  </p>
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Main 2-Column Content: Payment Information + Proofs/Audit */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* C. EXPANDABLE PAYMENT DETAILS */}
        <Card className="lg:col-span-7">
          <CardHeader className="border-b border-[var(--border)] pb-3">
            <button
              type="button"
              aria-expanded={showPaymentDetails}
              onClick={() => setShowPaymentDetails((v) => !v)}
              className="flex w-full items-center justify-between gap-2 text-left cursor-pointer"
            >
              <div>
                <CardTitle>Payment Details</CardTitle>
                <CardDescription>
                  Date, UPI reference, internal ID, payment method, and notes.
                </CardDescription>
              </div>
              <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--muted-foreground)]">
                {showPaymentDetails ? (
                  <ChevronUp className="h-4 w-4" />
                ) : (
                  <ChevronDown className="h-4 w-4" />
                )}
              </span>
            </button>
          </CardHeader>
          {showPaymentDetails && (
            <CardContent className="p-0">
              <dl className="divide-y divide-[var(--border)] text-xs">
                {particularItems.map((item) => (
                  <div
                    key={item.label}
                    className="grid grid-cols-1 gap-1 px-5 py-3 sm:grid-cols-3 sm:gap-4"
                  >
                    <dt className="font-medium text-[var(--muted-foreground)]">
                      {item.label}
                    </dt>
                    <dd className="sm:col-span-2 font-medium text-[var(--foreground)] break-words">
                      {item.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          )}
        </Card>

        {/* D & E. PAYMENT PROOF + AUDIT HISTORY */}
        <div className="space-y-5 lg:col-span-5">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
              <div>
                <CardTitle>Payment Proof &amp; Attachments</CardTitle>
                <CardDescription>
                  Private workspace-isolated documents ({documents.length})
                </CardDescription>
              </div>
              <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--surface-subtle)]">
                {proofUploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ImagePlus className="h-3.5 w-3.5" />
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
            </CardHeader>
            <CardContent className="pt-4 space-y-2.5 text-xs">
              {proofMsg && (
                <p
                  className={cn(
                    "rounded-xl border px-3 py-2 text-[11px]",
                    proofMsg.type === "error"
                      ? "border-[var(--money-out-border)] bg-[var(--money-out-bg)] text-[var(--money-out-text)]"
                      : "border-[var(--money-in-border)] bg-[var(--money-in-bg)] text-[var(--money-in-text)]",
                  )}
                >
                  {proofMsg.text}
                </p>
              )}

              {documents.length === 0 ? (
                <p className="rounded-xl border border-dashed border-[var(--border)] px-3 py-5 text-center text-[var(--muted-foreground)]">
                  No payment proofs attached yet.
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
                        className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/55 p-2.5"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (isImg && r2Configured) {
                              setPreviewDoc(d);
                            } else if (r2Configured) {
                              window.open(
                                `/api/documents/${encodeURIComponent(d.id)}/content`,
                                "_blank",
                                "noopener,noreferrer",
                              );
                            }
                          }}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left cursor-pointer"
                        >
                          {isImg && r2Configured ? (
                            /* eslint-disable-next-line @next/next/no-img-element */
                            <img
                              src={`/api/documents/${encodeURIComponent(d.id)}/content`}
                              alt={d.title}
                              className="h-12 w-12 shrink-0 rounded-lg border border-[var(--border)] bg-white object-contain"
                            />
                          ) : (
                            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)]">
                              <FileText className="h-4 w-4" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="truncate font-medium text-[var(--foreground)]">
                              {d.title}
                            </div>
                            <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                              {d.fileName}
                              {d.createdAt
                                ? ` · ${formatPaymentDateOnly(d.createdAt)}`
                                : ""}
                            </div>
                          </div>
                        </button>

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
                                    `/api/documents/${encodeURIComponent(d.id)}/content`,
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
                            onClick={() => void handleRemoveProof(d)}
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
            <CardContent className="pt-3.5 space-y-2.5 text-xs">
              {auditLogs.length === 0 ? (
                <p className="text-[var(--muted-foreground)]">
                  No audit entries yet.
                </p>
              ) : (
                <>
                  {visibleAuditLogs.map((a) => (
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
                        {formatPaymentDateTime(a.createdAt)}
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
                              <span className="text-[var(--muted-foreground)]">
                                →
                              </span>
                              <span className="font-medium text-[var(--foreground)]">
                                {c.next ?? "—"}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                  {auditLogs.length > 5 && (
                    <button
                      type="button"
                      onClick={() => setShowAllAudit((prev) => !prev)}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--net-text)] hover:underline cursor-pointer"
                    >
                      {showAllAudit ? (
                        <>
                          <ChevronUp className="h-3.5 w-3.5" />
                          Show recent only
                        </>
                      ) : (
                        <>
                          <ChevronDown className="h-3.5 w-3.5" />
                          Show older history ({auditLogs.length - 5} more)
                        </>
                      )}
                    </button>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      {/* F. EDIT TRANSACTION DIALOG (Only when user clicks Edit) */}
      <Dialog
        open={isEditing}
        onOpenChange={(next) => {
          if (!next) handleCancelEdit();
        }}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader className="border-b border-[var(--border)] pb-3">
            <DialogTitle>Edit Transaction</DialogTitle>
            <DialogDescription>
              Update permitted ledger fields. All changes are recorded in the
              Audit History.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSave} className="space-y-4 p-5 pt-4 text-xs">
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="mb-1 block font-medium text-[var(--foreground)]">
                  Purpose / Description
                </label>
                <Input
                  value={purpose}
                  onChange={(e) => setPurpose(e.target.value)}
                  required
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[var(--foreground)]">
                  Category
                </label>
                <Input
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  required
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[var(--foreground)]">
                  Payment Method
                </label>
                <select
                  value={method}
                  onChange={(e) => setMethod(e.target.value as PaymentMethod)}
                  className={SELECT_CONTROL_CLASS}
                >
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {m.replace(/_/g, " ").toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium text-[var(--foreground)]">
                  Status
                </label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as PaymentStatus)}
                  className={SELECT_CONTROL_CLASS}
                >
                  {PAYMENT_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {formatStatusLabel(s)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium text-[var(--foreground)]">
                  Payment Date
                </label>
                <Input
                  type="date"
                  value={txDate}
                  onChange={(e) => setTxDate(e.target.value)}
                  required
                />
              </div>
              <div className="sm:col-span-2">
                <ProjectSelectorField
                  id="edit-tx-project"
                  label="Related Project (optional)"
                  workspaceId={transaction.workspaceId}
                  workspaces={workspaces}
                  projects={projects}
                  value={editProjectId}
                  onChange={setEditProjectId}
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block font-medium text-[var(--foreground)]">
                  UTR / Reference Number
                </label>
                <Input
                  value={referenceNumber}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                  placeholder="Optional UTR or transaction ID"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block font-medium text-[var(--foreground)]">
                  Notes
                </label>
                <Textarea
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleCancelEdit}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={saving || !editDirty}>
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save Changes
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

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
                  src={`/api/documents/${encodeURIComponent(previewDoc.id)}/content`}
                  alt={previewDoc.title}
                  className="max-h-[65dvh] w-auto object-contain"
                />
              </div>
              <div className="flex justify-end gap-2">
                <a
                  href={`/api/documents/${encodeURIComponent(previewDoc.id)}/content`}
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

      {/* Payment Receipt / Voucher Modal */}
      {voucherOpen && (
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
