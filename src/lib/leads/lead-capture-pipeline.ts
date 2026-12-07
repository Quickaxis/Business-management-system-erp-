import {
  buildLeadJobStatusMessage,
  classifyProviderError,
  computeRetryDelayMs,
} from "./lead-capture-errors.ts";
import {
  buildLeadActivitySummary,
  type LeadCaptureExtraction,
} from "./lead-capture-schema.ts";
import type {
  LeadCaptureJobRecord,
  LeadCaptureJobStatus,
  LeadCaptureProcessingStage,
} from "./lead-capture-types.ts";
import type { TranscribeAudioResult } from "./lead-transcription.ts";

export interface DbLeadCaptureJobRow {
  id: string;
  user_id: string;
  workspace_id: string;
  document_id: string | null;
  storage_object_key: string;
  file_name: string;
  mime_type: string;
  file_size_bytes: number;
  duration_seconds: number | null;
  content_hash: string;
  phone_number: string;
  normalized_mobile: string;
  status: LeadCaptureJobStatus;
  processing_stage?: LeadCaptureProcessingStage | null;
  transcript_provider?: string | null;
  transcribed_at?: string | null;
  retry_count: number;
  max_attempts: number;
  next_retry_at: string;
  locked_until: string | null;
  worker_token: string | null;
  started_at: string | null;
  completed_at: string | null;
  error_category: string | null;
  error_message: string | null;
  lead_id: string | null;
  lead_activity_id: string | null;
  matched_existing_lead: boolean;
  transcript: string | null;
  extracted_payload: LeadCaptureExtraction | null;
  created_at: string;
  updated_at: string;
}

export function mapLeadCaptureJobRow(
  row: DbLeadCaptureJobRow,
  workspaceName?: string | null,
): LeadCaptureJobRecord {
  return {
    id: row.id,
    userId: row.user_id,
    workspaceId: row.workspace_id,
    workspaceName: workspaceName ?? null,
    documentId: row.document_id,
    fileName: row.file_name,
    mimeType: row.mime_type,
    fileSizeBytes: Number(row.file_size_bytes),
    durationSeconds:
      row.duration_seconds !== null && row.duration_seconds !== undefined
        ? Number(row.duration_seconds)
        : null,
    contentHash: row.content_hash,
    phoneNumber: row.phone_number,
    normalizedMobile: row.normalized_mobile,
    status: row.status,
    processingStage: row.processing_stage ?? null,
    transcriptProvider: row.transcript_provider ?? null,
    transcribedAt: row.transcribed_at ?? null,
    retryCount: Number(row.retry_count ?? 0),
    maxAttempts: Number(row.max_attempts ?? 6),
    nextRetryAt: row.next_retry_at,
    errorCategory: row.error_category,
    errorMessage: row.error_message,
    leadId: row.lead_id,
    leadActivityId: row.lead_activity_id,
    matchedExistingLead: Boolean(row.matched_existing_lead),
    transcript: row.transcript,
    extractedPayload: row.extracted_payload,
    createdAt: row.created_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
  };
}

export interface LeadCaptureWorkerDeps {
  verifyUserAndWorkspace: (
    userId: string,
    workspaceId: string,
  ) => Promise<{ allowed: boolean; reason?: string }>;
  downloadAudioBytes: (objectKey: string) => Promise<Uint8Array>;
  transcribeAudio: (params: {
    audioBytes: Uint8Array;
    mimeType: string;
    durationSeconds: number | null;
  }) => Promise<TranscribeAudioResult>;
  saveTranscript: (params: {
    jobId: string;
    workerToken: string;
    transcript: string;
    provider: string;
  }) => Promise<void>;
  extractLead: (params: {
    transcript: string;
    referenceDateIso: string;
  }) => Promise<{ extraction: LeadCaptureExtraction; modelUsed: string }>;
  completeLeadJob: (params: {
    jobId: string;
    workerToken: string;
    extraction: LeadCaptureExtraction;
    requirementsSummary: string | null;
    extractedBudget: number | null;
    followUpIso: string | null;
    activitySummary: string;
  }) => Promise<
    | { ok: true; leadId: string | null; matchedExistingLead: boolean }
    | { ok: false; staleWorkerToken: boolean; error: string }
  >;
  finalizeAlreadyCompleted: (params: {
    jobId: string;
    workerToken: string;
    completedAt: string;
  }) => Promise<void>;
  scheduleRetry: (params: {
    jobId: string;
    workerToken: string;
    nextRetryCount: number;
    nextRetryAtIso: string;
    category: string;
    message: string;
    stage: LeadCaptureProcessingStage;
  }) => Promise<void>;
  markPermanentFailed: (params: {
    jobId: string;
    workerToken: string;
    nextRetryCount: number;
    category: string;
    message: string;
  }) => Promise<void>;
  getIstDateIso?: () => string;
  nowMs?: () => number;
  randomFn?: () => number;
  logInfo?: (event: string, payload: Record<string, unknown>) => void;
}

function defaultGetIstDateIso(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export async function processLeadCaptureJobWithDeps(
  job: DbLeadCaptureJobRow,
  workerToken: string,
  deps: LeadCaptureWorkerDeps,
): Promise<"completed" | "retried" | "failed"> {
  const nowMs = deps.nowMs ?? (() => Date.now());
  const startedAt = nowMs();

  // Idempotency guard: if lead + activity were already created, finalize safely
  if (job.lead_id && job.lead_activity_id) {
    await deps.finalizeAlreadyCompleted({
      jobId: job.id,
      workerToken,
      completedAt: job.completed_at ?? new Date(nowMs()).toISOString(),
    });
    return "completed";
  }

  const log =
    deps.logInfo ??
    ((event, payload) => console.info(event, JSON.stringify(payload)));

  const handleFailure = async (opts: {
    category: string;
    detail: string;
    retryable: boolean;
    retryAfterMs?: number | null;
    nextStage: LeadCaptureProcessingStage;
    provider?: string | null;
    modelId?: string | null;
    httpStatus?: number | null;
  }): Promise<"retried" | "failed"> => {
    const maxAttempts = Math.max(1, Number(job.max_attempts ?? 6));
    const nextRetryCount = Number(job.retry_count ?? 0) + 1;
    const canRetry = opts.retryable && nextRetryCount < maxAttempts;
    const message = buildLeadJobStatusMessage({
      canRetry,
      nextRetryCount,
      maxAttempts,
      detail: opts.detail,
    });

    log("[lead-capture-worker]", {
      jobId: job.id,
      processingStage: opts.nextStage,
      provider: opts.provider ?? null,
      modelId: opts.modelId ?? null,
      httpStatus: opts.httpStatus ?? null,
      errorCategory: opts.category,
      attemptNumber: nextRetryCount,
      durationMs: nowMs() - startedAt,
      mimeType: job.mime_type,
      fileSizeBytes: Number(job.file_size_bytes),
      outcome: canRetry ? "retried" : "failed",
    });

    if (canRetry) {
      const delayMs = computeRetryDelayMs({
        retryCount: Number(job.retry_count ?? 0),
        retryAfterMs: opts.retryAfterMs,
        randomFn: deps.randomFn,
      });
      await deps.scheduleRetry({
        jobId: job.id,
        workerToken,
        nextRetryCount,
        nextRetryAtIso: new Date(nowMs() + delayMs).toISOString(),
        category: opts.category,
        message,
        stage: opts.nextStage,
      });
      return "retried";
    }

    await deps.markPermanentFailed({
      jobId: job.id,
      workerToken,
      nextRetryCount,
      category: opts.category,
      message,
    });
    return "failed";
  };

  // 1. Re-verify user & workspace authorization independently on the server
  const authCheck = await deps.verifyUserAndWorkspace(
    job.user_id,
    job.workspace_id,
  );
  if (!authCheck.allowed) {
    return handleFailure({
      category: "auth_error",
      detail: authCheck.reason ?? "Workspace authorization denied.",
      retryable: false,
      nextStage: "failed",
    });
  }

  // 2. Stage A: Speech-to-Text (ONLY when transcript is not already persisted)
  let transcript = job.transcript?.trim() ?? "";
  let transcriptProvider = job.transcript_provider ?? null;

  if (!transcript) {
    let audioBytes: Uint8Array;
    try {
      audioBytes = await deps.downloadAudioBytes(job.storage_object_key);
    } catch (err) {
      return handleFailure({
        category: "storage_error",
        detail:
          err instanceof Error
            ? err.message
            : "Unable to read voice note from private storage.",
        retryable: true,
        nextStage: "queued",
      });
    }

    try {
      const sttRes = await deps.transcribeAudio({
        audioBytes,
        mimeType: job.mime_type,
        durationSeconds: job.duration_seconds,
      });
      transcript = sttRes.transcript.trim();
      transcriptProvider = sttRes.provider;
    } catch (err) {
      const classified = classifyProviderError(err, "stt");
      return handleFailure({
        category: classified.category,
        detail: classified.detail,
        retryable: classified.retryable,
        retryAfterMs: classified.retryAfterMs,
        nextStage: "queued",
        provider: "gemini_stt",
        httpStatus: classified.upstreamStatus,
      });
    }

    try {
      await deps.saveTranscript({
        jobId: job.id,
        workerToken,
        transcript,
        provider: transcriptProvider ?? "unknown",
      });
    } catch (err) {
      return handleFailure({
        category: "db_error",
        detail:
          err instanceof Error
            ? err.message
            : "Unable to save voice note transcript.",
        retryable: true,
        nextStage: "queued",
      });
    }
  }

  // 3. Stage B: Text-Only Lead Extraction (never re-transcribes)
  let ext: LeadCaptureExtraction;
  let modelUsed = "unknown";
  try {
    const extractRes = await deps.extractLead({
      transcript,
      referenceDateIso: (deps.getIstDateIso ?? defaultGetIstDateIso)(),
    });
    ext = extractRes.extraction;
    modelUsed = extractRes.modelUsed;
  } catch (err) {
    const classified = classifyProviderError(err, "extraction");
    return handleFailure({
      category: classified.category,
      detail: classified.detail,
      retryable: classified.retryable,
      retryAfterMs: classified.retryAfterMs,
      nextStage: "extracting",
      provider: "gemini_extraction",
      httpStatus: classified.upstreamStatus,
    });
  }

  // 4. Atomic lead deduplication, safe merge, activity creation, and job completion
  const reqParts = [
    ext.customer_requirements,
    ext.plot_or_flat_size ? `Size: ${ext.plot_or_flat_size}` : null,
    ext.purchase_timeline ? `Timeline: ${ext.purchase_timeline}` : null,
    ext.budget_text ? `Budget note: ${ext.budget_text}` : null,
  ].filter((v): v is string => Boolean(v && v.trim()));

  const extractedBudget = ext.budget_max_inr ?? ext.budget_min_inr ?? null;
  const followUpIso = ext.suggested_follow_up_date
    ? `${ext.suggested_follow_up_date}T10:00:00+05:30`
    : null;
  const activitySummary = buildLeadActivitySummary(ext, false);

  const completeRes = await deps.completeLeadJob({
    jobId: job.id,
    workerToken,
    extraction: ext,
    requirementsSummary: reqParts.length > 0 ? reqParts.join(" · ") : null,
    extractedBudget,
    followUpIso,
    activitySummary,
  });

  if (!completeRes.ok) {
    if (completeRes.staleWorkerToken) {
      return "failed";
    }
    return handleFailure({
      category: "db_error",
      detail: completeRes.error || "Unable to persist extracted lead atomically.",
      retryable: true,
      nextStage: "extracting",
    });
  }

  log("[lead-capture-worker]", {
    jobId: job.id,
    processingStage: "completed",
    provider: transcriptProvider ?? "gemini_stt",
    modelId: modelUsed,
    httpStatus: 200,
    errorCategory: null,
    attemptNumber: Number(job.retry_count ?? 0) + 1,
    durationMs: nowMs() - startedAt,
    mimeType: job.mime_type,
    fileSizeBytes: Number(job.file_size_bytes),
    leadId: completeRes.leadId,
    matchedExistingLead: completeRes.matchedExistingLead,
    temperature: ext.lead_temperature,
    score: ext.lead_score,
  });

  return "completed";
}
