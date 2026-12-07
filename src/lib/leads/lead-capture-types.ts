import type { LeadCaptureExtraction } from "./lead-capture-schema.ts";

export type LeadCaptureJobStatus =
  | "queued"
  | "processing"
  | "completed"
  | "failed";

export type LeadCaptureProcessingStage =
  | "uploaded"
  | "queued"
  | "transcribing"
  | "extracting"
  | "completed"
  | "failed";

export interface LeadCaptureJobRecord {
  id: string;
  userId: string;
  workspaceId: string;
  workspaceName?: string | null;
  documentId: string | null;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  durationSeconds: number | null;
  contentHash: string;
  phoneNumber: string;
  normalizedMobile: string;
  status: LeadCaptureJobStatus;
  processingStage?: LeadCaptureProcessingStage | null;
  transcriptProvider?: string | null;
  transcribedAt?: string | null;
  retryCount: number;
  maxAttempts: number;
  nextRetryAt: string;
  errorCategory: string | null;
  errorMessage: string | null;
  leadId: string | null;
  leadActivityId: string | null;
  matchedExistingLead: boolean;
  transcript: string | null;
  extractedPayload: LeadCaptureExtraction | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export type LeadCaptureDisplayState =
  | "uploaded"
  | "queued"
  | "transcribing"
  | "extracting"
  | "retry_scheduled"
  | "completed"
  | "failed";

export function getLeadCaptureJobDisplayState(job: {
  status: LeadCaptureJobStatus;
  processingStage?: LeadCaptureProcessingStage | null;
  transcript?: string | null;
  retryCount: number;
}): { state: LeadCaptureDisplayState; label: string } {
  if (job.status === "completed") {
    return { state: "completed", label: "Completed" };
  }
  if (job.status === "failed") {
    return { state: "failed", label: "Failed — action required" };
  }
  if (job.status === "queued" && job.retryCount > 0) {
    return { state: "retry_scheduled", label: "Retrying" };
  }
  if (job.status === "queued") {
    if (job.processingStage === "uploaded") {
      return { state: "uploaded", label: "Uploaded" };
    }
    return { state: "queued", label: "Queued" };
  }
  if (
    job.processingStage === "extracting" ||
    (job.transcript && job.transcript.trim().length > 0)
  ) {
    return { state: "extracting", label: "Extracting" };
  }
  return { state: "transcribing", label: "Transcribing" };
}

export function formatLeadCaptureRetryTime(nextRetryAt: string): string | null {
  const ts = Date.parse(nextRetryAt);
  if (!Number.isFinite(ts)) return null;
  return new Intl.DateTimeFormat("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(ts));
}

export function sanitizeLeadCaptureJobErrorMessage(job: {
  status: LeadCaptureJobStatus;
  retryCount?: number;
  nextRetryAt?: string | null;
  errorMessage: string | null;
}): string | null {
  if (!job.errorMessage) return null;
  const trimmed = job.errorMessage.trim();
  if (!trimmed) return null;
  const isActuallyRetrying =
    job.status === "queued" &&
    Number(job.retryCount ?? 0) > 0 &&
    Boolean(job.nextRetryAt && Number.isFinite(Date.parse(job.nextRetryAt)));

  if (!isActuallyRetrying) {
    // Never show "Retry scheduled automatically" unless status is queued and next_retry_at exists
    const cleaned = trimmed
      .replace(/\s*Retry scheduled automatically\.?/gi, "")
      .replace(/\s*Automatic retry \d+\/\d+ scheduled\.?/gi, "")
      .trim();
    if (job.status === "failed") {
      return cleaned || "Voice lead processing failed. Click Retry to try again.";
    }
    return cleaned || null;
  }
  return trimmed;
}

export function deduplicateVisibleLeadJobs(
  jobs: LeadCaptureJobRecord[],
): LeadCaptureJobRecord[] {
  const seenHashes = new Set<string>();
  const result: LeadCaptureJobRecord[] = [];
  for (const job of jobs) {
    if (
      job.status !== "queued" &&
      job.status !== "processing" &&
      job.status !== "failed"
    ) {
      continue;
    }
    const key = job.contentHash?.trim() || job.id;
    if (seenHashes.has(key)) continue;
    seenHashes.add(key);
    result.push(job);
  }
  return result;
}

export function formatLeadCaptureJobSummary(job: LeadCaptureJobRecord): string {
  const { state } = getLeadCaptureJobDisplayState(job);
  if (state === "retry_scheduled") {
    const retryTime = formatLeadCaptureRetryTime(job.nextRetryAt);
    const timePart = retryTime ? ` · next retry at ${retryTime}` : "";
    return `Retrying ${job.phoneNumber} (attempt ${job.retryCount}/${job.maxAttempts}${timePart})…`;
  }
  if (state === "uploaded") {
    return `Uploaded voice note for ${job.phoneNumber}…`;
  }
  if (state === "queued") {
    return `Queued voice note for ${job.phoneNumber}…`;
  }
  if (state === "transcribing") {
    return `Transcribing voice note for ${job.phoneNumber}…`;
  }
  if (state === "extracting") {
    return `Extracting lead details for ${job.phoneNumber}…`;
  }
  if (state === "completed") {
    const ext = job.extractedPayload;
    const nameLabel = ext?.customer_name || job.phoneNumber;
    const temp = ext?.lead_temperature
      ? ` · ${ext.lead_temperature.toUpperCase()}`
      : "";
    return job.matchedExistingLead
      ? `Updated existing lead ${nameLabel}${temp}.`
      : `Created lead ${nameLabel}${temp}.`;
  }

  return (
    sanitizeLeadCaptureJobErrorMessage(job) ||
    "Voice lead processing failed — action required."
  );
}
