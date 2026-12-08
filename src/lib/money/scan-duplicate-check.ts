import type { PaymentScanJobStatus } from "./scan-jobs-types.ts";

export const EMPTY_BUFFER_SHA256_HEX =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

export type ScanDuplicateKind =
  | "none"
  | "queued_job"
  | "processing_job"
  | "completed_scan"
  | "recorded_transaction"
  | "existing_document";

export interface DuplicateTransactionSummary {
  id: string;
  purpose: string;
  amount: number;
  transactionDate: string;
  referenceNumber: string;
  direction: "in" | "out";
}

export interface DuplicateDocumentSummary {
  id: string;
  title: string;
  fileName: string;
}

export interface DuplicateScanJobSummary {
  id: string;
  status: PaymentScanJobStatus;
  documentId: string | null;
  transactionId: string | null;
  duplicateTransactionId: string | null;
  fileName: string;
  createdAt: string;
  errorMessage: string | null;
}

export interface ScreenshotDuplicateCheckResult {
  duplicateKind: ScanDuplicateKind;
  isDuplicate: boolean;
  canRetry: boolean;
  message: string | null;
  duplicateTransaction: DuplicateTransactionSummary | null;
  duplicateDocument: DuplicateDocumentSummary | null;
  duplicateJob: DuplicateScanJobSummary | null;
}

/**
 * Validates that a SHA-256 hex digest is 64 lowercase hex characters and NOT the
 * digest of an empty 0-byte buffer.
 */
export function normalizeSha256Hex(
  hash: string | null | undefined,
): string | null {
  if (typeof hash !== "string") return null;
  const normalized = hash.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalized)) return null;
  if (normalized === EMPTY_BUFFER_SHA256_HEX) return null;
  return normalized;
}

export function evaluateDuplicateScanState(params: {
  contentHash?: string | null;
  matchingTransaction?: DuplicateTransactionSummary | null;
  matchingJobs?: DuplicateScanJobSummary[];
  matchingDocument?: DuplicateDocumentSummary | null;
}): ScreenshotDuplicateCheckResult {
  const normalizedHash = normalizeSha256Hex(params.contentHash);
  const matchingTx = params.matchingTransaction ?? null;

  if (matchingTx) {
    return {
      duplicateKind: "recorded_transaction",
      isDuplicate: true,
      canRetry: false,
      message: "A transaction with this payment reference has already been recorded.",
      duplicateTransaction: matchingTx,
      duplicateDocument: null,
      duplicateJob: null,
    };
  }

  const jobs = normalizedHash ? (params.matchingJobs ?? []) : [];
  const failedDocIds = new Set<string>();
  for (const job of jobs) {
    if (job.status === "failed" && job.documentId) {
      failedDocIds.add(job.documentId);
    }
  }

  const processingJob = jobs.find((j) => j.status === "processing") ?? null;
  if (processingJob) {
    return {
      duplicateKind: "processing_job",
      isDuplicate: true,
      canRetry: false,
      message: "This screenshot is currently being processed.",
      duplicateTransaction: null,
      duplicateDocument: null,
      duplicateJob: processingJob,
    };
  }

  const queuedJob = jobs.find((j) => j.status === "queued") ?? null;
  if (queuedJob) {
    return {
      duplicateKind: "queued_job",
      isDuplicate: true,
      canRetry: false,
      message: "This screenshot is already waiting to be processed.",
      duplicateTransaction: null,
      duplicateDocument: null,
      duplicateJob: queuedJob,
    };
  }

  const completedJob =
    jobs.find((j) => j.status === "saved" || j.status === "needs_review") ??
    null;
  if (completedJob) {
    return {
      duplicateKind: "completed_scan",
      isDuplicate: true,
      canRetry: false,
      message: "This screenshot has already been scanned.",
      duplicateTransaction: null,
      duplicateDocument: null,
      duplicateJob: completedJob,
    };
  }

  const matchingDoc =
    normalizedHash &&
    params.matchingDocument &&
    !failedDocIds.has(params.matchingDocument.id)
      ? params.matchingDocument
      : null;

  if (matchingDoc) {
    return {
      duplicateKind: "existing_document",
      isDuplicate: true,
      canRetry: false,
      message: "This screenshot has already been uploaded.",
      duplicateTransaction: null,
      duplicateDocument: matchingDoc,
      duplicateJob: null,
    };
  }

  return {
    duplicateKind: "none",
    isDuplicate: false,
    canRetry: jobs.some((j) => j.status === "failed"),
    message: null,
    duplicateTransaction: null,
    duplicateDocument: null,
    duplicateJob: null,
  };
}

export interface DuplicateCheckDbDeps {
  findTransactionByRef: (
    workspaceId: string,
    referenceNumber: string,
  ) => Promise<DuplicateTransactionSummary | null>;
  findScanJobsByHash: (
    workspaceId: string,
    contentHash: string,
  ) => Promise<DuplicateScanJobSummary[]>;
  findActiveDocumentByHash: (
    workspaceId: string,
    contentHash: string,
    excludeDocumentIds: string[],
  ) => Promise<DuplicateDocumentSummary | null>;
}

export async function runScreenshotDuplicateCheck(
  deps: DuplicateCheckDbDeps,
  params: {
    workspaceId: string;
    referenceNumber?: string | null;
    contentHash?: string | null;
  },
): Promise<{
  ok: boolean;
  error?: string;
  result: ScreenshotDuplicateCheckResult;
}> {
  const workspaceId = params.workspaceId.trim();
  if (!workspaceId) {
    return {
      ok: false,
      error: "Workspace ID is required.",
      result: evaluateDuplicateScanState({}),
    };
  }

  const rawHash = params.contentHash;
  const hasRawHash =
    typeof rawHash === "string" && rawHash.trim().length > 0;
  const normalizedHash = normalizeSha256Hex(rawHash);
  if (hasRawHash && !normalizedHash) {
    return {
      ok: false,
      error: "Invalid screenshot SHA-256 hash.",
      result: evaluateDuplicateScanState({}),
    };
  }

  const ref = params.referenceNumber?.trim() ?? "";

  const [matchingTransaction, matchingJobs] = await Promise.all([
    ref.length >= 4
      ? deps.findTransactionByRef(workspaceId, ref)
      : Promise.resolve(null),
    normalizedHash
      ? deps.findScanJobsByHash(workspaceId, normalizedHash)
      : Promise.resolve([]),
  ]);

  const failedDocIds = matchingJobs
    .filter((j) => j.status === "failed" && j.documentId)
    .map((j) => j.documentId as string);

  const matchingDocument =
    normalizedHash && !matchingTransaction
      ? await deps.findActiveDocumentByHash(
          workspaceId,
          normalizedHash,
          failedDocIds,
        )
      : null;

  return {
    ok: true,
    result: evaluateDuplicateScanState({
      contentHash: normalizedHash,
      matchingTransaction,
      matchingJobs,
      matchingDocument,
    }),
  };
}

