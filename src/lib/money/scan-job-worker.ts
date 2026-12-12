import "server-only";
import { GoogleGenAI } from "@google/genai";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { combineIstDateAndTime, normalizeTransactionDateForStorage } from "@/lib/date/payment-datetime";
import { evaluateActiveAccountAndWorkspaceAccess } from "@/lib/auth/suspension-guard";
import { isMissingColumnError, isMissingRelationOrFunctionError } from "@/lib/data/query-error-utils";
import { resolveActiveStorageProvider, resolveSupabaseStorageBucket } from "@/lib/storage/provider-config";
import { getSupabasePublicConfig } from "@/lib/supabase/config";
import { isR2Configured, getR2ObjectStream } from "@/lib/r2/client";
import { sendFcmNotificationToUser } from "@/lib/push/fcm";
import { classifyGeminiError, withTransientRetry } from "./scan-error-classifier";
import {
  DEFAULT_GEMINI_MODEL,
  evaluateAutoRecordEligibility,
  GEMINI_EXTRACTION_SYSTEM_PROMPT,
  normalizeExtractedDateForInput,
  PAYMENT_SCREENSHOT_RESPONSE_JSON_SCHEMA,
  paymentScreenshotExtractionSchema,
  resolveCounterpartyFromExtraction,
} from "./scan-payment-schema";
import type {
  PaymentScanJobRecord,
  PaymentScanJobStatus,
  ScanJobExtractedPayload,
} from "./scan-jobs-types";

interface DbScanJobRow {
  id: string;
  user_id: string;
  workspace_id: string;
  document_id: string | null;
  storage_object_key: string;
  file_name: string;
  mime_type: string;
  file_size_bytes: number;
  content_hash: string;
  status: PaymentScanJobStatus;
  retry_count: number;
  max_attempts: number;
  next_retry_at: string;
  locked_until: string | null;
  worker_token: string | null;
  started_at: string | null;
  completed_at: string | null;
  error_category: string | null;
  error_message: string | null;
  transaction_id: string | null;
  duplicate_transaction_id: string | null;
  extracted_payload: ScanJobExtractedPayload | null;
  created_at: string;
  updated_at: string;
}

export function mapScanJobRow(
  row: DbScanJobRow,
  workspaceName?: string | null,
): PaymentScanJobRecord {
  return {
    id: row.id,
    userId: row.user_id,
    workspaceId: row.workspace_id,
    workspaceName: workspaceName ?? null,
    documentId: row.document_id,
    fileName: row.file_name,
    mimeType: row.mime_type,
    fileSizeBytes: Number(row.file_size_bytes),
    contentHash: row.content_hash,
    status: row.status,
    retryCount: Number(row.retry_count ?? 0),
    maxAttempts: Number(row.max_attempts ?? 3),
    errorCategory: row.error_category,
    errorMessage: row.error_message,
    transactionId: row.transaction_id,
    duplicateTransactionId: row.duplicate_transaction_id,
    extractedPayload: row.extracted_payload,
    createdAt: row.created_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
  };
}

export function createServiceRoleClient(): SupabaseClient | null {
  const pubCfg = getSupabasePublicConfig();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!pubCfg?.url || !serviceKey) return null;
  return createClient(pubCfg.url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function verifyJobUserAndWorkspace(
  admin: SupabaseClient,
  userId: string,
  workspaceId: string,
): Promise<{ allowed: boolean; reason?: string }> {
  const [profileRes, wsRes, memberRes] = await Promise.all([
    admin.from("profiles").select("account_status").eq("id", userId).maybeSingle(),
    admin
      .from("workspaces")
      .select("id, status, owner_user_id")
      .eq("id", workspaceId)
      .maybeSingle(),
    admin
      .from("workspace_members")
      .select("workspace_id, role, status")
      .eq("workspace_id", workspaceId)
      .eq("user_id", userId)
      .maybeSingle(),
  ]);

  const profileError =
    profileRes.error && isMissingColumnError(profileRes.error)
      ? null
      : profileRes.error;

  const decision = evaluateActiveAccountAndWorkspaceAccess({
    userId,
    profileAccountStatus:
      (profileRes.data as { account_status?: string } | null)?.account_status ??
      null,
    profileError,
    workspaceRecord: wsRes.data as
      | { id: string; status?: string | null; owner_user_id?: string | null }
      | null,
    workspaceError: wsRes.error,
    membershipRecord: memberRes.data as
      | { workspace_id?: string; role?: string | null; status?: string | null }
      | null,
    membershipError: memberRes.error,
  });

  if (!decision.allowed) {
    return { allowed: false, reason: decision.reason };
  }
  return { allowed: true };
}

async function downloadScreenshotBytes(
  admin: SupabaseClient,
  objectKey: string,
): Promise<Uint8Array> {
  const provider = resolveActiveStorageProvider(process.env).provider;
  if (provider === "r2" && isR2Configured()) {
    const streamRes = await getR2ObjectStream(objectKey);
    if (!streamRes.ok || !streamRes.stream) {
      throw new Error("Unable to download screenshot from R2 storage.");
    }
    if (streamRes.stream instanceof Uint8Array) {
      return streamRes.stream;
    }
    const buf = await new Response(streamRes.stream).arrayBuffer();
    return new Uint8Array(buf);
  }

  const bucketId = resolveSupabaseStorageBucket(process.env);
  if (!bucketId) {
    throw new Error("Supabase Storage bucket is not configured.");
  }
  const { data, error } = await admin.storage
    .from(bucketId)
    .download(objectKey);
  if (error || !data) {
    throw new Error("Unable to download screenshot from private storage.");
  }
  return new Uint8Array(await data.arrayBuffer());
}

async function markJobFailedOrRetry(
  admin: SupabaseClient,
  job: DbScanJobRow,
  workerToken: string,
  opts: {
    category: string;
    message: string;
    retryable: boolean;
  },
) {
  const nextRetryCount = job.retry_count + 1;
  const canRetry = opts.retryable && nextRetryCount < job.max_attempts;
  const backoffSeconds = Math.min(300, 15 * 2 ** job.retry_count);

  if (canRetry) {
    await admin
      .from("payment_scan_jobs")
      .update({
        status: "queued",
        retry_count: nextRetryCount,
        next_retry_at: new Date(Date.now() + backoffSeconds * 1000).toISOString(),
        locked_until: null,
        worker_token: null,
        error_category: opts.category,
        error_message: opts.message,
      })
      .eq("id", job.id)
      .eq("worker_token", workerToken);
    return;
  }

  await admin
    .from("payment_scan_jobs")
    .update({
      status: "failed",
      retry_count: nextRetryCount,
      locked_until: null,
      worker_token: null,
      completed_at: new Date().toISOString(),
      error_category: opts.category,
      error_message: opts.message,
    })
    .eq("id", job.id)
    .eq("worker_token", workerToken);
}

async function processClaimedJob(
  admin: SupabaseClient,
  job: DbScanJobRow,
  workerToken: string,
): Promise<"saved" | "needs_review" | "retried" | "failed"> {
  const startedAt = Date.now();

  // Idempotency guard: if a transaction is already linked, finalize safely
  if (job.transaction_id) {
    await admin
      .from("payment_scan_jobs")
      .update({
        status: "saved",
        locked_until: null,
        worker_token: null,
        completed_at: job.completed_at ?? new Date().toISOString(),
      })
      .eq("id", job.id)
      .eq("worker_token", workerToken);
    return "saved";
  }

  // 1. Independently verify user & workspace authorization
  const authCheck = await verifyJobUserAndWorkspace(
    admin,
    job.user_id,
    job.workspace_id,
  );
  if (!authCheck.allowed) {
    await markJobFailedOrRetry(admin, job, workerToken, {
      category: "auth_error",
      message: authCheck.reason ?? "Workspace authorization denied.",
      retryable: false,
    });
    return "failed";
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    await markJobFailedOrRetry(admin, job, workerToken, {
      category: "config_error",
      message: "GEMINI_API_KEY is not configured on the server.",
      retryable: false,
    });
    return "failed";
  }
  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;

  // 2. Download original private screenshot & call Gemini
  let base64Data: string;
  try {
    const bytes = await downloadScreenshotBytes(admin, job.storage_object_key);
    base64Data = Buffer.from(bytes).toString("base64");
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Storage read failed.";
    await markJobFailedOrRetry(admin, job, workerToken, {
      category: "storage_error",
      message: msg,
      retryable: true,
    });
    return job.retry_count + 1 < job.max_attempts ? "retried" : "failed";
  }

  let extraction;
  try {
    const ai = new GoogleGenAI({ apiKey });
    const response = await withTransientRetry(
      () =>
        ai.models.generateContent({
          model,
          contents: [
            {
              role: "user",
              parts: [
                { text: GEMINI_EXTRACTION_SYSTEM_PROMPT },
                {
                  inlineData: {
                    mimeType: job.mime_type,
                    data: base64Data,
                  },
                },
              ],
            },
          ],
          config: {
            temperature: 0.1,
            responseMimeType: "application/json",
            responseJsonSchema: PAYMENT_SCREENSHOT_RESPONSE_JSON_SCHEMA,
            abortSignal: AbortSignal.timeout(25_000),
          },
        }),
      { maxRetries: 1, baseDelayMs: 600, maxDelayMs: 1500 },
    );

    const rawText = response.text?.trim();
    if (!rawText) {
      throw new Error("Gemini returned an empty response.");
    }
    const parsedJson = JSON.parse(rawText) as unknown;
    const validated = paymentScreenshotExtractionSchema.safeParse(parsedJson);
    if (!validated.success) {
      await markJobFailedOrRetry(admin, job, workerToken, {
        category: "schema_mismatch",
        message: "Extracted screenshot data did not match the expected payment schema.",
        retryable: false,
      });
      return "failed";
    }
    extraction = validated.data;
  } catch (err) {
    const classified = classifyGeminiError(err);
    await markJobFailedOrRetry(admin, job, workerToken, {
      category: classified.category,
      message: classified.userMessage,
      retryable: classified.retryable,
    });
    return classified.retryable && job.retry_count + 1 < job.max_attempts
      ? "retried"
      : "failed";
  }

  const { counterpartyName, counterpartyUpiId, ownAccountNote } =
    resolveCounterpartyFromExtraction(extraction);
  const bestRef = (
    extraction.bank_reference_number ||
    extraction.transaction_id ||
    ""
  ).trim();

  // 3. Duplicate UTR / Reference check in workspace
  let duplicateSummary: ScanJobExtractedPayload["duplicateSummary"] = null;
  if (bestRef.length >= 4) {
    const { data: txMatches } = await admin
      .from("transactions")
      .select("id, purpose, amount, reference_number")
      .eq("workspace_id", job.workspace_id)
      .is("deleted_at", null)
      .ilike("reference_number", bestRef)
      .limit(1);

    const hit = txMatches?.[0];
    if (hit) {
      duplicateSummary = {
        transactionId: hit.id,
        purpose: hit.purpose,
        amount: Number(hit.amount ?? 0),
        referenceNumber: hit.reference_number ?? bestRef,
      };
    }
  }

  const eligibility = evaluateAutoRecordEligibility(extraction);

  if (duplicateSummary || !eligibility.autoRecord || !extraction.amount_paise) {
    const reasons = duplicateSummary
      ? [
          `Reference ${duplicateSummary.referenceNumber} already exists in this workspace.`,
          ...eligibility.reasons,
        ]
      : eligibility.reasons;

    const payload: ScanJobExtractedPayload = {
      extraction,
      reviewReasons: reasons,
      resolvedPartyName: counterpartyName || null,
      resolvedPartyUpiId: counterpartyUpiId || null,
      ownAccountNote: ownAccountNote || null,
      duplicateSummary,
    };

    await admin
      .from("payment_scan_jobs")
      .update({
        status: "needs_review",
        duplicate_transaction_id: duplicateSummary?.transactionId ?? null,
        extracted_payload: payload,
        locked_until: null,
        worker_token: null,
        completed_at: new Date().toISOString(),
        error_category: null,
        error_message: null,
      })
      .eq("id", job.id)
      .eq("worker_token", workerToken);

    console.info(
      "[scan-job-worker]",
      JSON.stringify({
        jobId: job.id,
        outcome: "needs_review",
        durationMs: Date.now() - startedAt,
      }),
    );
    return "needs_review";
  }

  // 4. Auto-record eligible completed transaction (checking approval policy first)
  const direction: "in" | "out" =
    extraction.transaction_direction === "money_in" ? "in" : "out";
  const amountInr = extraction.amount_paise / 100;
  const category = direction === "in" ? "Customer Payment" : "Vendor Payment";
  const txDateYmd =
    normalizeExtractedDateForInput(extraction.transaction_date) ||
    new Date().toISOString().slice(0, 10);
  const structuredDate = normalizeTransactionDateForStorage(
    combineIstDateAndTime(txDateYmd, extraction.transaction_time),
  );

  if (direction === "out") {
    const { data: policyRow, error: policyErr } = await admin
      .from("approval_policies")
      .select("is_enabled, require_all_operations, min_amount")
      .eq("workspace_id", job.workspace_id)
      .eq("operation_type", "money_out")
      .maybeSingle();

    if (
      !policyErr &&
      policyRow?.is_enabled &&
      (policyRow.require_all_operations ||
        amountInr >= Number(policyRow.min_amount ?? 0))
    ) {
      const payload: ScanJobExtractedPayload = {
        extraction,
        reviewReasons: [
          "This workspace requires maker-checker approval for Money Out payments of this amount.",
        ],
        resolvedPartyName: counterpartyName || null,
        resolvedPartyUpiId: counterpartyUpiId || null,
        ownAccountNote: ownAccountNote || null,
      };
      await admin
        .from("payment_scan_jobs")
        .update({
          status: "needs_review",
          extracted_payload: payload,
          locked_until: null,
          worker_token: null,
          completed_at: new Date().toISOString(),
        })
        .eq("id", job.id)
        .eq("worker_token", workerToken);
      return "needs_review";
    }
    if (policyErr && !isMissingRelationOrFunctionError(policyErr)) {
      console.warn("[scan-job-worker:policy-check]", policyErr.message);
    }
  }

  // Resolve or create person in workspace
  let resolvedPersonId: string | null = null;
  if (counterpartyName) {
    const { data: peopleRows } = await admin
      .from("people")
      .select("id, full_name")
      .eq("workspace_id", job.workspace_id)
      .is("deleted_at", null)
      .ilike("full_name", counterpartyName)
      .limit(1);

    if (peopleRows?.[0]?.id) {
      resolvedPersonId = peopleRows[0].id;
    } else {
      const newPersonId = crypto.randomUUID();
      const { error: personErr } = await admin.from("people").insert({
        id: newPersonId,
        workspace_id: job.workspace_id,
        full_name: counterpartyName,
        roles: [],
        created_by: job.user_id,
      });
      if (!personErr) {
        resolvedPersonId = newPersonId;
        await admin.from("person_workspace_links").upsert(
          {
            person_id: newPersonId,
            workspace_id: job.workspace_id,
            roles: [],
            is_active: true,
            created_by: job.user_id,
          },
          { onConflict: "person_id,workspace_id" },
        );
      }
    }
  }

  const purpose =
    extraction.description ||
    (counterpartyName
      ? `${direction === "in" ? "Received from" : "Paid to"} ${counterpartyName}`
      : direction === "in"
        ? "Payment Received"
        : "Payment Paid");

  const noteParts = [
    ownAccountNote,
    extraction.payment_application
      ? `App: ${extraction.payment_application}`
      : "",
    extraction.bank_name ? `Bank: ${extraction.bank_name}` : "",
    counterpartyUpiId ? `Party UPI: ${counterpartyUpiId}` : "",
    extraction.transaction_id &&
    extraction.bank_reference_number &&
    extraction.transaction_id !== extraction.bank_reference_number
      ? `Txn ID: ${extraction.transaction_id}`
      : "",
  ].filter(Boolean);

  const txId = crypto.randomUUID();
  const { error: txErr } = await admin.from("transactions").insert({
    id: txId,
    workspace_id: job.workspace_id,
    person_id: resolvedPersonId,
    direction,
    amount: amountInr,
    currency: "INR",
    transaction_date: structuredDate,
    purpose,
    category,
    payment_method: extraction.payment_method ?? "upi",
    reference_number: bestRef || null,
    status: job.document_id ? "proof_attached" : "recorded",
    notes: noteParts.join(" · ") || null,
    created_by: job.user_id,
  });

  if (txErr) {
    await markJobFailedOrRetry(admin, job, workerToken, {
      category: "db_error",
      message: "Unable to record extracted transaction.",
      retryable: true,
    });
    return job.retry_count + 1 < job.max_attempts ? "retried" : "failed";
  }

  // Link original private screenshot document to the newly created transaction
  if (job.document_id) {
    await admin
      .from("documents")
      .update({
        transaction_id: txId,
        person_id: resolvedPersonId,
        title: `${direction === "in" ? "Receipt" : "Payment"} Proof — ${purpose}`,
      })
      .eq("id", job.document_id)
      .eq("workspace_id", job.workspace_id);
  }

  const finalPayload: ScanJobExtractedPayload = {
    extraction,
    reviewReasons: [],
    resolvedPartyName: counterpartyName || null,
    resolvedPartyUpiId: counterpartyUpiId || null,
    ownAccountNote: ownAccountNote || null,
  };

  await admin
    .from("payment_scan_jobs")
    .update({
      status: "saved",
      transaction_id: txId,
      extracted_payload: finalPayload,
      locked_until: null,
      worker_token: null,
      completed_at: new Date().toISOString(),
      error_category: null,
      error_message: null,
    })
    .eq("id", job.id)
    .eq("worker_token", workerToken);

  console.info(
    "[scan-job-worker]",
    JSON.stringify({
      jobId: job.id,
      outcome: "saved",
      durationMs: Date.now() - startedAt,
    }),
  );
  return "saved";
}

export async function drainPaymentScanQueue(options?: {
  limit?: number;
  leaseSeconds?: number;
}): Promise<{
  ok: boolean;
  claimed: number;
  saved: number;
  needsReview: number;
  retried: number;
  failed: number;
}> {
  const admin = createServiceRoleClient();
  if (!admin) {
    return {
      ok: false,
      claimed: 0,
      saved: 0,
      needsReview: 0,
      retried: 0,
      failed: 0,
    };
  }

  const workerToken = crypto.randomUUID();
  const { data: claimedRows, error } = await admin.rpc(
    "claim_payment_scan_jobs",
    {
      p_worker_token: workerToken,
      p_limit: options?.limit ?? 5,
      p_lease_seconds: options?.leaseSeconds ?? 90,
    },
  );

  if (error || !Array.isArray(claimedRows) || claimedRows.length === 0) {
    return {
      ok: !error,
      claimed: 0,
      saved: 0,
      needsReview: 0,
      retried: 0,
      failed: 0,
    };
  }

  let saved = 0;
  let needsReview = 0;
  let retried = 0;
  let failed = 0;

  for (const row of claimedRows as DbScanJobRow[]) {
    const outcome = await processClaimedJob(admin, row, workerToken);
    if (outcome === "saved") saved += 1;
    else if (outcome === "needs_review") needsReview += 1;
    else if (outcome === "retried") retried += 1;
    else failed += 1;

    if (outcome === "saved" || outcome === "needs_review" || outcome === "failed") {
      const title =
        outcome === "saved"
          ? "Payment scan saved"
          : outcome === "needs_review"
            ? "Payment scan ready for review"
            : "Payment scan failed";
      const body =
        outcome === "saved"
          ? "Your payment screenshot has been recorded in Money."
          : outcome === "needs_review"
            ? "Open BizFlow to review and confirm the scanned payment."
            : "Open BizFlow to inspect or retry the payment scan.";
      void sendFcmNotificationToUser({
        admin,
        userId: row.user_id,
        title,
        body,
        data: {
          type: "payment_scan_job",
          jobId: row.id,
          workspaceId: row.workspace_id,
          outcome,
        },
      }).catch(() => {});
    }
  }

  return {
    ok: true,
    claimed: claimedRows.length,
    saved,
    needsReview,
    retried,
    failed,
  };
}
