import type { LeadCaptureExtraction } from "./lead-capture-schema.ts";

export type LeadCaptureJobStatus =
  | "queued"
  | "processing"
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
  | "queued"
  | "processing"
  | "retry_scheduled"
  | "completed"
  | "failed";

export function getLeadCaptureJobDisplayState(job: {
  status: LeadCaptureJobStatus;
  retryCount: number;
}): { state: LeadCaptureDisplayState; label: string } {
  if (job.status === "queued" && job.retryCount > 0) {
    return { state: "retry_scheduled", label: "Retry scheduled" };
  }
  if (job.status === "queued") {
    return { state: "queued", label: "Queued" };
  }
  if (job.status === "processing") {
    return { state: "processing", label: "Processing" };
  }
  if (job.status === "completed") {
    return { state: "completed", label: "Completed" };
  }
  return { state: "failed", label: "Failed" };
}

export function formatLeadCaptureJobSummary(job: LeadCaptureJobRecord): string {
  if (job.status === "queued" && job.retryCount > 0) {
    return `Retry scheduled for ${job.phoneNumber} (attempt ${job.retryCount}/${job.maxAttempts})...`;
  }
  if (job.status === "queued" || job.status === "processing") {
    return `AI is processing voice note for ${job.phoneNumber}...`;
  }

  if (job.status === "completed") {
    const ext = job.extractedPayload;
    const nameLabel = ext?.customer_name || job.phoneNumber;
    const temp = ext?.lead_temperature
      ? ` · ${ext.lead_temperature.toUpperCase()}`
      : "";
    return job.matchedExistingLead
      ? `Updated existing lead ${nameLabel}${temp}.`
      : `Created lead ${nameLabel}${temp}.`;
  }

  return job.errorMessage || "Background AI lead processing failed.";
}

