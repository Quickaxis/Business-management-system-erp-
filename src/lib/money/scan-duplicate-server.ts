import { isMissingRelationOrFunctionError } from "@/lib/data/query-error-utils";
import {
  runScreenshotDuplicateCheck,
  type DuplicateScanJobSummary,
  type ScreenshotDuplicateCheckResult,
} from "@/lib/money/scan-duplicate-check";
import type { PaymentScanJobStatus } from "@/lib/money/scan-jobs-types";
import {
  findActiveDocumentByContentHashInWorkspace,
} from "@/lib/storage/service";

type ServerSupabaseClient = Parameters<
  typeof findActiveDocumentByContentHashInWorkspace
>[0];

export async function checkScreenshotDuplicateInWorkspace(params: {
  supabase: ServerSupabaseClient;
  workspaceId: string;
  referenceNumber?: string | null;
  contentHash?: string | null;
}): Promise<{
  ok: boolean;
  error?: string;
  migrationMissing?: boolean;
  result: ScreenshotDuplicateCheckResult;
}> {
  let migrationMissing = false;

  const checkRes = await runScreenshotDuplicateCheck(
    {
      findTransactionByRef: async (workspaceId, referenceNumber) => {
        const { data: txMatches } = await params.supabase
          .from("transactions")
          .select(
            "id, purpose, amount, transaction_date, reference_number, direction",
          )
          .eq("workspace_id", workspaceId)
          .is("deleted_at", null)
          .ilike("reference_number", referenceNumber)
          .limit(1);

        const hit = txMatches?.[0];
        if (!hit) return null;
        return {
          id: hit.id,
          purpose: hit.purpose,
          amount: Number(hit.amount ?? 0),
          transactionDate: hit.transaction_date,
          referenceNumber: hit.reference_number ?? referenceNumber,
          direction: hit.direction === "in" ? "in" : "out",
        };
      },
      findScanJobsByHash: async (workspaceId, contentHash) => {
        const { data: rows, error } = await params.supabase
          .from("payment_scan_jobs")
          .select(
            "id, status, document_id, transaction_id, duplicate_transaction_id, file_name, created_at, error_message",
          )
          .eq("workspace_id", workspaceId)
          .eq("content_hash", contentHash)
          .order("created_at", { ascending: false })
          .limit(10);

        if (error) {
          if (isMissingRelationOrFunctionError(error)) {
            migrationMissing = true;
          }
          return [];
        }

        return (rows ?? []).map((row: Record<string, unknown>): DuplicateScanJobSummary => ({
          id: String(row.id),
          status: row.status as PaymentScanJobStatus,
          documentId: row.document_id ? String(row.document_id) : null,
          transactionId: row.transaction_id
            ? String(row.transaction_id)
            : null,
          duplicateTransactionId: row.duplicate_transaction_id
            ? String(row.duplicate_transaction_id)
            : null,
          fileName: String(row.file_name ?? ""),
          createdAt: String(row.created_at ?? ""),
          errorMessage: row.error_message ? String(row.error_message) : null,
        }));
      },
      findActiveDocumentByHash: async (
        workspaceId,
        contentHash,
        excludeDocumentIds,
      ) => {
        const doc = await findActiveDocumentByContentHashInWorkspace(
          params.supabase,
          workspaceId,
          contentHash,
          { excludeDocumentIds },
        );
        if (!doc) return null;
        return {
          id: doc.id,
          title: doc.title,
          fileName: doc.fileName,
        };
      },
    },
    {
      workspaceId: params.workspaceId,
      referenceNumber: params.referenceNumber,
      contentHash: params.contentHash,
    },
  );

  return {
    ...checkRes,
    migrationMissing,
  };
}
