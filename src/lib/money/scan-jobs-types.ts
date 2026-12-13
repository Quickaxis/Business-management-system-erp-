import type { PaymentScreenshotExtraction } from "./scan-payment-schema.ts";

export type PaymentScanJobStatus =
  | "queued"
  | "processing"
  | "saved"
  | "needs_review"
  | "failed";

export interface ScanJobExtractedPayload {
  extraction: PaymentScreenshotExtraction;
  reviewReasons: string[];
  resolvedPartyName?: string | null;
  resolvedPartyUpiId?: string | null;
  ownAccountNote?: string | null;
  duplicateSummary?: {
    transactionId: string;
    purpose: string;
    amount: number;
    referenceNumber: string;
  } | null;
}

export interface PaymentScanJobRecord {
  id: string;
  userId: string;
  workspaceId: string;
  workspaceName?: string | null;
  documentId: string | null;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  contentHash: string;
  status: PaymentScanJobStatus;
  retryCount: number;
  maxAttempts: number;
  errorCategory: string | null;
  errorMessage: string | null;
  transactionId: string | null;
  duplicateTransactionId: string | null;
  extractedPayload: ScanJobExtractedPayload | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export function formatScanJobSummary(job: PaymentScanJobRecord): string {
  if (job.status === "queued" || job.status === "processing") {
    return "AI is reading your payment screenshot in the background...";
  }

  const ext = job.extractedPayload?.extraction;
  if (job.status === "saved" && ext?.amount_paise) {
    const amountInr = ext.amount_paise / 100;
    const formatted = new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: "INR",
      minimumFractionDigits: 0,
      maximumFractionDigits: amountInr % 1 === 0 ? 0 : 2,
    }).format(amountInr);
    const party =
      job.extractedPayload?.resolvedPartyName ||
      job.extractedPayload?.resolvedPartyUpiId ||
      "Counterparty";
    return ext.transaction_direction === "money_in"
      ? `${formatted} received from ${party}. Transaction recorded.`
      : `${formatted} paid to ${party}. Transaction recorded.`;
  }

  if (job.status === "saved") {
    return "Transaction recorded automatically.";
  }

  if (job.status === "needs_review") {
    if (job.duplicateTransactionId || job.extractedPayload?.duplicateSummary) {
      return "Possible duplicate payment detected. Review before saving.";
    }
    return "Payment details need your review.";
  }

  return job.errorMessage || "Background AI scan failed.";
}

