"use client";

import * as React from "react";
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  FileDown,
  FileText,
  Loader2,
  Plus,
  Share2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useWorkspace } from "@/context/workspace-context";
import { formatPaymentDateTime } from "@/lib/date/payment-datetime";
import { shareFileWithSystemSheet } from "@/lib/documents/share-utils";
import { markReceiptGenerated } from "@/lib/finance/receipt-status";
import { resolveTransactionDisplay } from "@/lib/finance/transaction-display";
import { buildBrandedTransactionPdf } from "@/lib/finance/voucher-client-builder";
import {
  downloadPdfBytes,
  normalizeProofBlobToPdfImage,
} from "@/lib/finance/voucher-image-client";
import type { VoucherProofImageInput } from "@/lib/finance/voucher-pdf";
import { formatCurrency } from "@/lib/format";
import { isProofImageMimeOrFileName } from "@/lib/r2/proof-validation";
import { cn } from "@/lib/utils";
import type { TransactionRecord } from "@/types/workspace";

export interface SavedProofDocRef {
  id: string;
  fileName: string;
  title?: string;
  mimeType?: string | null;
}

export function PaymentSuccessReceiptScreen({
  transaction,
  pendingSync = false,
  proofFiles = [],
  proofDocuments = [],
  onAddAnother,
  onViewTransaction,
  onDone,
}: {
  transaction: TransactionRecord;
  pendingSync?: boolean;
  proofFiles?: File[];
  proofDocuments?: SavedProofDocRef[];
  onAddAnother: () => void;
  onViewTransaction: () => void;
  onDone: () => void;
}) {
  const { user, workspaces, r2Configured } = useWorkspace();
  const [generating, setGenerating] = React.useState(false);
  const [sharing, setSharing] = React.useState(false);
  const [receiptReady, setReceiptReady] = React.useState(true);
  const [feedback, setFeedback] = React.useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const cachedPdfRef = React.useRef<{
    txId: string;
    file: File;
    bytes: Uint8Array;
    fileName: string;
    label: string;
    documentNumber: string;
  } | null>(null);

  const isOut = transaction.direction === "out";
  const txDisplay = resolveTransactionDisplay(transaction);
  const counterpartyLabel =
    txDisplay.counterpartyName ||
    txDisplay.categoryLabel ||
    (isOut ? "General Expense" : "Business Income");
  const methodLabel = transaction.paymentMethod
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());

  const hasProof =
    proofFiles.length > 0 ||
    proofDocuments.some((d) =>
      isProofImageMimeOrFileName(d.mimeType ?? undefined, d.fileName),
    );

  async function resolveProofImages(): Promise<VoucherProofImageInput[]> {
    const images: VoucherProofImageInput[] = [];
    for (const file of proofFiles) {
      images.push(
        await normalizeProofBlobToPdfImage({
          blob: file,
          fileName: file.name,
          title: file.name,
        }),
      );
    }

    if (images.length === 0 && proofDocuments.length > 0) {
      for (const doc of proofDocuments) {
        if (!isProofImageMimeOrFileName(doc.mimeType ?? undefined, doc.fileName)) {
          continue;
        }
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
        images.push(
          await normalizeProofBlobToPdfImage({
            blob,
            fileName: doc.fileName,
            title: doc.title,
          }),
        );
      }
    }

    return images;
  }

  async function ensurePdfBuilt() {
    if (cachedPdfRef.current && cachedPdfRef.current.txId === transaction.id) {
      return cachedPdfRef.current;
    }
    const proofImages = await resolveProofImages();
    const out = await buildBrandedTransactionPdf({
      transaction,
      workspaces,
      user: {
        fullName: user.fullName,
        email: user.email,
      },
      proofImages: proofImages.length > 0 ? proofImages : undefined,
    });
    const built = {
      txId: transaction.id,
      file: out.file,
      bytes: out.bytes,
      fileName: out.fileName,
      label: out.label,
      documentNumber: out.documentNumber,
    };
    cachedPdfRef.current = built;
    markReceiptGenerated(transaction.id);
    setReceiptReady(true);
    return built;
  }

  async function handleShareReceipt() {
    if (sharing || generating) return;
    setSharing(true);
    setFeedback(null);
    try {
      const built = await ensurePdfBuilt();
      const shareRes = await shareFileWithSystemSheet({
        file: built.file,
        title: built.fileName,
        text: `${built.label} ${built.documentNumber}`,
      });
      if (!shareRes.ok && shareRes.method === "unsupported") {
        downloadPdfBytes(built.bytes, built.fileName);
        setFeedback({
          type: "success",
          text: `Saved ${built.fileName} for sharing.`,
        });
      } else if (shareRes.ok && shareRes.method === "native-share") {
        setFeedback({
          type: "success",
          text: `Opened share sheet for ${built.fileName}.`,
        });
      }
    } catch (err) {
      setFeedback({
        type: "error",
        text: err instanceof Error ? err.message : "Unable to share receipt.",
      });
    } finally {
      setSharing(false);
    }
  }

  async function handleViewReceiptPdf() {
    if (generating || sharing) return;
    setGenerating(true);
    setFeedback(null);
    try {
      const built = await ensurePdfBuilt();
      downloadPdfBytes(built.bytes, built.fileName);
      setFeedback({
        type: "success",
        text: `Receipt PDF ready (${built.fileName}).`,
      });
    } catch (err) {
      setFeedback({
        type: "error",
        text:
          err instanceof Error ? err.message : "Receipt generation failed.",
      });
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Hero Confirmation */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface-subtle)]/55 p-4 text-center">
        <div
          className={cn(
            "mx-auto flex h-11 w-11 items-center justify-center rounded-full",
            pendingSync
              ? "bg-[var(--pending-bg)] text-[var(--pending-text)]"
              : "bg-[var(--money-in-bg)] text-[var(--money-in-text)]",
          )}
        >
          {pendingSync ? (
            <Clock className="h-6 w-6" />
          ) : (
            <CheckCircle2 className="h-6 w-6" />
          )}
        </div>

        <h3 className="mt-2.5 text-base font-semibold text-[var(--foreground)]">
          {pendingSync
            ? "Saved Offline — Pending Sync"
            : "Payment Recorded Successfully"}
        </h3>

        <div
          className={cn(
            "mt-1.5 text-3xl font-bold tabular-nums",
            isOut ? "text-[var(--money-out-text)]" : "text-[var(--money-in-text)]",
          )}
        >
          {isOut ? "-" : "+"}
          {formatCurrency(transaction.amount)}
        </div>

        <p className="mt-1 text-xs font-medium text-[var(--muted-foreground)]">
          {isOut ? "Paid to" : "Received from"} {counterpartyLabel} ·{" "}
          {methodLabel}
        </p>

        <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2 text-[11px] text-[var(--muted-foreground)]">
          <span>
            {formatPaymentDateTime(
              transaction.transactionDate,
              transaction.notes,
            )}
          </span>
          <span>·</span>
          <span className="font-semibold text-[var(--foreground)]">
            {pendingSync
              ? "Pending sync"
              : transaction.status === "pending"
                ? "Pending"
                : transaction.status === "cancelled"
                  ? "Cancelled"
                  : isOut
                    ? "PAID"
                    : "RECEIVED"}
          </span>
          {transaction.referenceNumber && (
            <>
              <span>·</span>
              <span className="font-mono">Ref: {transaction.referenceNumber}</span>
            </>
          )}
        </div>
        {transaction.purpose && (
          <p className="mt-1 text-xs font-medium text-[var(--foreground)]">
            {transaction.purpose}
          </p>
        )}
      </div>

      {/* Payment Receipt Card */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[var(--foreground)]">
            Payment Receipt
          </span>
          <Badge variant={pendingSync ? "warning" : receiptReady ? "positive" : "neutral"}>
            {pendingSync ? "Pending sync" : receiptReady ? "Ready" : "Available"}
          </Badge>
        </div>

        <div className="flex items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/50 px-3 py-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--money-out-bg)] text-[var(--money-out-text)]">
            <FileText className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-[var(--foreground)]">
              BizFlow Payment Receipt
            </div>
            <div className="text-[11px] text-[var(--muted-foreground)]">
              {hasProof
                ? "Receipt PDF with original payment proof"
                : "Branded BizFlow PDF receipt"}
            </div>
          </div>
        </div>

        {feedback && (
          <p
            className={cn(
              "rounded-xl border px-3 py-2 text-xs",
              feedback.type === "error"
                ? "border-[var(--money-out-border)] bg-[var(--money-out-bg)] text-[var(--money-out-text)]"
                : "border-[var(--money-in-border)] bg-[var(--money-in-bg)] text-[var(--money-in-text)]",
            )}
          >
            {feedback.text}
          </p>
        )}

        <div className="space-y-2">
          <button
            type="button"
            disabled={sharing || generating}
            onClick={() => void handleShareReceipt()}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-[var(--primary)] px-4 text-xs font-semibold text-[var(--primary-foreground)] shadow-sm transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            {sharing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Share2 className="h-4 w-4" />
            )}
            Share Receipt
          </button>

          <button
            type="button"
            disabled={generating || sharing}
            onClick={() => void handleViewReceiptPdf()}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 text-xs font-medium text-[var(--foreground)] transition-colors hover:bg-[var(--surface-subtle)] disabled:opacity-50 cursor-pointer"
          >
            {generating ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <FileDown className="h-4 w-4" />
            )}
            View Receipt PDF
          </button>
        </div>
      </div>

      {/* Secondary Actions */}
      <div className="space-y-2 pt-1">
        <button
          type="button"
          onClick={onAddAnother}
          className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 text-xs font-medium text-[var(--foreground)] transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          Add Another Payment
        </button>

        <div className="grid grid-cols-2 gap-2">
          {!pendingSync && (
            <button
              type="button"
              onClick={onViewTransaction}
              className="flex h-9 items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--foreground)] transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              View Transaction
            </button>
          )}
          <button
            type="button"
            onClick={onDone}
            className={cn(
              "flex h-9 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] px-3 text-xs font-semibold text-[var(--foreground)] transition-colors hover:bg-[var(--surface-hover)] cursor-pointer",
              pendingSync && "col-span-2",
            )}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
