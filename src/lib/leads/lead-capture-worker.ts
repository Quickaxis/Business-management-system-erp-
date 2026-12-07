import "server-only";
import { GoogleGenAI } from "@google/genai";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { evaluateActiveAccountAndWorkspaceAccess } from "@/lib/auth/suspension-guard";
import { isMissingColumnError } from "@/lib/data/query-error-utils";
import {
  classifyGeminiError,
  withTransientRetry,
} from "@/lib/money/scan-error-classifier";
import { getR2ObjectStream, isR2Configured } from "@/lib/r2/client";
import {
  resolveActiveStorageProvider,
  resolveSupabaseStorageBucket,
} from "@/lib/storage/provider-config";
import { getSupabasePublicConfig } from "@/lib/supabase/config";
import {
  buildLeadActivitySummary,
  buildLeadCaptureSystemPrompt,
  DEFAULT_LEAD_GEMINI_MODEL,
  LEAD_CAPTURE_RESPONSE_JSON_SCHEMA,
  leadCaptureExtractionSchema,
  normalizeLeadCaptureModelOutput,
  normalizeRealEstateExtraction,
  type LeadCaptureExtraction,
} from "./lead-capture-schema";
import type {
  LeadCaptureJobRecord,
  LeadCaptureJobStatus,
} from "./lead-capture-types";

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
    retryCount: Number(row.retry_count ?? 0),
    maxAttempts: Number(row.max_attempts ?? 3),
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

export function createLeadCaptureServiceRoleClient(): SupabaseClient | null {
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

async function downloadAudioBytes(
  admin: SupabaseClient,
  objectKey: string,
): Promise<Uint8Array> {
  const provider = resolveActiveStorageProvider(process.env).provider;
  if (provider === "r2" && isR2Configured()) {
    const streamRes = await getR2ObjectStream(objectKey);
    if (!streamRes.ok || !streamRes.stream) {
      throw new Error("Unable to download voice note from R2 storage.");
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
    throw new Error("Unable to download voice note from private storage.");
  }
  return new Uint8Array(await data.arrayBuffer());
}

export function mapLeadGeminiError(err: unknown): {
  category: string;
  message: string;
  retryable: boolean;
} {
  const classified = classifyGeminiError(err);
  switch (classified.category) {
    case "service_unavailable":
      return {
        category: classified.category,
        message:
          "Gemini AI is temporarily experiencing high demand. Retry scheduled automatically.",
        retryable: true,
      };
    case "quota_exceeded":
      return {
        category: classified.category,
        message:
          "Gemini AI rate limit reached. Retry scheduled automatically.",
        retryable: true,
      };
    case "timeout":
    case "network_error":
      return {
        category: classified.category,
        message:
          "Gemini AI timed out or hit a temporary network issue. Retry scheduled automatically.",
        retryable: true,
      };
    case "auth_error":
      return {
        category: classified.category,
        message: "Gemini API authentication failed on the server.",
        retryable: false,
      };
    case "model_unavailable":
      return {
        category: classified.category,
        message: "Configured Gemini audio model is unavailable.",
        retryable: false,
      };
    case "invalid_request":
      return {
        category: classified.category,
        message: "Voice recording could not be processed by Gemini AI.",
        retryable: false,
      };
    default:
      return {
        category: classified.category,
        message: classified.retryable
          ? "Temporary AI processing error. Retry scheduled automatically."
          : "Unable to extract lead details from this voice recording.",
        retryable: classified.retryable,
      };
  }
}

async function markLeadJobFailedOrRetry(
  admin: SupabaseClient,
  job: DbLeadCaptureJobRow,
  workerToken: string,
  opts: {
    category: string;
    message: string;
    retryable: boolean;
  },
): Promise<"retried" | "failed"> {
  const nextRetryCount = job.retry_count + 1;
  const canRetry = opts.retryable && nextRetryCount < job.max_attempts;
  const backoffSeconds = Math.min(300, 15 * 2 ** job.retry_count);

  if (canRetry) {
    await admin
      .from("lead_capture_jobs")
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
    return "retried";
  }

  await admin
    .from("lead_capture_jobs")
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
  return "failed";
}

function getIstDateIso(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

async function processClaimedLeadJob(
  admin: SupabaseClient,
  job: DbLeadCaptureJobRow,
  workerToken: string,
): Promise<"completed" | "retried" | "failed"> {
  const startedAt = Date.now();

  // Idempotency guard: if activity + lead were already recorded, finalize safely
  if (job.lead_id && job.lead_activity_id) {
    await admin
      .from("lead_capture_jobs")
      .update({
        status: "completed",
        locked_until: null,
        worker_token: null,
        completed_at: job.completed_at ?? new Date().toISOString(),
      })
      .eq("id", job.id)
      .eq("worker_token", workerToken);
    return "completed";
  }

  // 1. Re-verify user & workspace authorization independently on the server
  const authCheck = await verifyJobUserAndWorkspace(
    admin,
    job.user_id,
    job.workspace_id,
  );
  if (!authCheck.allowed) {
    return markLeadJobFailedOrRetry(admin, job, workerToken, {
      category: "auth_error",
      message: authCheck.reason ?? "Workspace authorization denied.",
      retryable: false,
    });
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return markLeadJobFailedOrRetry(admin, job, workerToken, {
      category: "config_error",
      message: "GEMINI_API_KEY is not configured on the server.",
      retryable: false,
    });
  }

  const model =
    process.env.GEMINI_LEAD_MODEL?.trim() ||
    process.env.GEMINI_MODEL?.trim() ||
    DEFAULT_LEAD_GEMINI_MODEL;

  // 2. Download private audio bytes
  let audioBytes: Uint8Array;
  try {
    audioBytes = await downloadAudioBytes(admin, job.storage_object_key);
  } catch (err) {
    return markLeadJobFailedOrRetry(admin, job, workerToken, {
      category: "storage_error",
      message:
        err instanceof Error
          ? err.message
          : "Unable to read voice note from private storage.",
      retryable: true,
    });
  }

  // 3. Process audio directly with Gemini
  let ext: LeadCaptureExtraction;
  try {
    const ai = new GoogleGenAI({ apiKey });
    const base64Audio = Buffer.from(audioBytes).toString("base64");
    const response = await withTransientRetry(
      async () =>
        ai.models.generateContent({
          model,
          contents: [
            {
              role: "user",
              parts: [
                {
                  inlineData: {
                    mimeType: job.mime_type,
                    data: base64Audio,
                  },
                },
                {
                  text: "Transcribe this voice note verbatim and extract the structured CRM lead JSON according to the system instructions.",
                },
              ],
            },
          ],
          config: {
            systemInstruction: buildLeadCaptureSystemPrompt(getIstDateIso()),
            responseMimeType: "application/json",
            responseJsonSchema: LEAD_CAPTURE_RESPONSE_JSON_SCHEMA,
            temperature: 0.1,
            abortSignal: AbortSignal.timeout(35_000),
          },
        }),
      { maxRetries: 1, baseDelayMs: 1_000, maxDelayMs: 3_000 },
    );

    const rawText = response.text?.trim() ?? "";
    if (!rawText) {
      throw new Error("Empty Gemini audio extraction response.");
    }
    const parsedJson = JSON.parse(rawText) as unknown;
    const normalizedJson = normalizeLeadCaptureModelOutput(parsedJson);
    const validated = leadCaptureExtractionSchema.safeParse(normalizedJson);
    if (!validated.success) {
      // Log only schema paths/codes. Never log the customer's transcript or raw model output.
      console.warn(
        "[lead-capture-worker] extraction validation failed",
        JSON.stringify({
          jobId: job.id,
          issues: validated.error.issues.map((issue) => ({
            path: issue.path.join("."),
            code: issue.code,
          })),
        }),
      );
      return markLeadJobFailedOrRetry(admin, job, workerToken, {
        category: "validation_error",
        message:
          "We couldn't reliably read the voice note. Retry once or use the manual lead form.",
        retryable: false,
      });
    }
    ext = normalizeRealEstateExtraction(validated.data);
  } catch (err) {
    const mapped = mapLeadGeminiError(err);
    return markLeadJobFailedOrRetry(admin, job, workerToken, mapped);
  }

  // 4. Atomically deduplicate, merge/insert lead, append 1 call activity, and finalize job
  //    inside a single PostgreSQL transaction with worker_token + advisory-lock protection.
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

  const { data: rpcRows, error: rpcErr } = await admin.rpc(
    "complete_lead_capture_job",
    {
      p_job_id: job.id,
      p_worker_token: workerToken,
      p_lead_name: ext.customer_name,
      p_interest: ext.property_or_product_interest,
      p_requirements: reqParts.length > 0 ? reqParts.join(" · ") : null,
      p_location: ext.preferred_location,
      p_budget: extractedBudget,
      p_priority: ext.lead_temperature,
      p_next_follow_up_at: followUpIso,
      p_notes: ext.customer_intent,
      p_ai_score: ext.lead_score,
      p_ai_insights: ext,
      p_transcript: ext.transcript,
      p_activity_summary: activitySummary,
      p_allow_name_upgrade: ext.field_confidence.customer_name !== "low",
      p_allow_interest_fill: ext.field_confidence.interest !== "low",
      p_allow_location_fill: ext.field_confidence.location !== "low",
      p_allow_budget_fill: ext.field_confidence.budget !== "low",
      p_allow_follow_up_fill: ext.field_confidence.timeline !== "low",
      p_allow_priority_upgrade: ext.field_confidence.overall !== "low",
    },
  );

  if (rpcErr) {
    const isStale = /stale worker token/i.test(rpcErr.message ?? "");
    if (isStale) {
      return "failed";
    }
    return markLeadJobFailedOrRetry(admin, job, workerToken, {
      category: "db_error",
      message: "Unable to persist extracted lead atomically.",
      retryable: true,
    });
  }

  const outcomeRow = (Array.isArray(rpcRows) ? rpcRows[0] : rpcRows) as
    | { lead_id?: string; matched_existing_lead?: boolean }
    | undefined;

  console.info(
    "[lead-capture-worker]",
    JSON.stringify({
      jobId: job.id,
      leadId: outcomeRow?.lead_id ?? null,
      matchedExistingLead: Boolean(outcomeRow?.matched_existing_lead),
      temperature: ext.lead_temperature,
      score: ext.lead_score,
      durationMs: Date.now() - startedAt,
    }),
  );

  return "completed";
}

export async function drainLeadCaptureQueue(options?: {
  limit?: number;
  leaseSeconds?: number;
  followUpBudgetMs?: number;
}): Promise<{
  ok: boolean;
  claimed: number;
  completed: number;
  retried: number;
  failed: number;
}> {
  const admin = createLeadCaptureServiceRoleClient();
  if (!admin) {
    return { ok: false, claimed: 0, completed: 0, retried: 0, failed: 0 };
  }

  const startedAt = Date.now();
  const followUpBudgetMs = options?.followUpBudgetMs ?? 25_000;

  async function runSinglePass() {
    if (!admin) {
      return { ok: false, claimed: 0, completed: 0, retried: 0, failed: 0 };
    }
    const workerToken = crypto.randomUUID();
    const { data: claimedRows, error } = await admin.rpc(
      "claim_lead_capture_jobs",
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
        completed: 0,
        retried: 0,
        failed: 0,
      };
    }

    let completed = 0;
    let retried = 0;
    let failed = 0;

    for (const row of claimedRows as DbLeadCaptureJobRow[]) {
      const outcome = await processClaimedLeadJob(admin, row, workerToken);
      if (outcome === "completed") completed += 1;
      else if (outcome === "retried") retried += 1;
      else failed += 1;
    }

    return {
      ok: true,
      claimed: claimedRows.length,
      completed,
      retried,
      failed,
    };
  }

  const first = await runSinglePass();
  if (!first.ok || first.retried === 0 || followUpBudgetMs <= 0) {
    return first;
  }

  // Bounded single follow-up pass for short retry backoffs (e.g. 15s on transient 503/429)
  // while keeping Postgres next_retry_at + SKIP LOCKED as the durable source of truth.
  const remainingMs = followUpBudgetMs - (Date.now() - startedAt);
  if (remainingMs <= 2_000) {
    return first;
  }

  const { data: nextRows } = await admin
    .from("lead_capture_jobs")
    .select("next_retry_at, retry_count, max_attempts")
    .eq("status", "queued")
    .order("next_retry_at", { ascending: true })
    .limit(5);

  const dueSoon = (nextRows ?? []).find(
    (r: { next_retry_at?: string; retry_count?: number; max_attempts?: number }) =>
      Number(r.retry_count ?? 0) < Number(r.max_attempts ?? 3) &&
      typeof r.next_retry_at === "string" &&
      new Date(r.next_retry_at).getTime() - Date.now() <= remainingMs - 1_500,
  );

  if (!dueSoon || typeof dueSoon.next_retry_at !== "string") {
    return first;
  }

  const waitMs = Math.max(
    0,
    Math.min(
      remainingMs - 1_500,
      new Date(dueSoon.next_retry_at).getTime() - Date.now() + 500,
    ),
  );
  if (waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }

  const followUp = await runSinglePass();
  return {
    ok: first.ok && followUp.ok,
    claimed: first.claimed + followUp.claimed,
    completed: first.completed + followUp.completed,
    retried: followUp.retried,
    failed: first.failed + followUp.failed,
  };
}

