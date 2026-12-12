import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { evaluateActiveAccountAndWorkspaceAccess } from "@/lib/auth/suspension-guard";
import {
  isMissingColumnError,
  isMissingRelationOrFunctionError,
} from "@/lib/data/query-error-utils";
import { getR2ObjectStream, isR2Configured } from "@/lib/r2/client";
import { sendFcmNotificationToUser } from "@/lib/push/fcm";
import {
  resolveActiveStorageProvider,
  resolveSupabaseStorageBucket,
} from "@/lib/storage/provider-config";
import { getSupabasePublicConfig } from "@/lib/supabase/config";
import { extractLeadFromTranscriptStageB } from "./lead-extraction";
import {
  mapLeadCaptureJobRow,
  processLeadCaptureJobWithDeps,
  type DbLeadCaptureJobRow,
} from "./lead-capture-pipeline";
import { transcribeAudioStageA } from "./lead-transcription";

export { mapLeadCaptureJobRow, type DbLeadCaptureJobRow };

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

async function persistStageATranscript(
  admin: SupabaseClient,
  params: {
    jobId: string;
    workerToken: string;
    transcript: string;
    provider: string;
  },
): Promise<void> {
  const { error: rpcErr } = await admin.rpc("save_lead_capture_transcript", {
    p_job_id: params.jobId,
    p_worker_token: params.workerToken,
    p_transcript: params.transcript,
    p_provider: params.provider,
  });

  if (!rpcErr) return;

  // Backward-compatible fallback if migration 20261207000001 has not been applied yet
  if (isMissingRelationOrFunctionError(rpcErr)) {
    const { error: updateErr } = await admin
      .from("lead_capture_jobs")
      .update({
        transcript: params.transcript,
        locked_until: new Date(Date.now() + 90_000).toISOString(),
      })
      .eq("id", params.jobId)
      .eq("worker_token", params.workerToken);
    if (updateErr) {
      throw new Error(updateErr.message);
    }
    return;
  }

  throw new Error(rpcErr.message || "Unable to save voice note transcript.");
}

async function updateJobWithOptionalStageColumns(
  admin: SupabaseClient,
  jobId: string,
  workerToken: string,
  basePatch: Record<string, unknown>,
  stagePatch: Record<string, unknown>,
): Promise<void> {
  const { error } = await admin
    .from("lead_capture_jobs")
    .update({ ...basePatch, ...stagePatch })
    .eq("id", jobId)
    .eq("worker_token", workerToken);

  if (error && isMissingColumnError(error)) {
    await admin
      .from("lead_capture_jobs")
      .update(basePatch)
      .eq("id", jobId)
      .eq("worker_token", workerToken);
  }
}

async function processClaimedLeadJob(
  admin: SupabaseClient,
  job: DbLeadCaptureJobRow,
  workerToken: string,
): Promise<"completed" | "retried" | "failed"> {
  return processLeadCaptureJobWithDeps(job, workerToken, {
    verifyUserAndWorkspace: (userId, workspaceId) =>
      verifyJobUserAndWorkspace(admin, userId, workspaceId),
    downloadAudioBytes: (objectKey) => downloadAudioBytes(admin, objectKey),
    transcribeAudio: (input) => transcribeAudioStageA(input),
    saveTranscript: (params) => persistStageATranscript(admin, params),
    extractLead: (input) => extractLeadFromTranscriptStageB(input),
    completeLeadJob: async (params) => {
      const { data: rpcRows, error: rpcErr } = await admin.rpc(
        "complete_lead_capture_job",
        {
          p_job_id: params.jobId,
          p_worker_token: params.workerToken,
          p_lead_name: params.extraction.customer_name,
          p_interest: params.extraction.property_or_product_interest,
          p_requirements: params.requirementsSummary,
          p_location: params.extraction.preferred_location,
          p_budget: params.extractedBudget,
          p_priority: params.extraction.lead_temperature,
          p_next_follow_up_at: params.followUpIso,
          p_notes: params.extraction.customer_intent,
          p_ai_score: params.extraction.lead_score,
          p_ai_insights: params.extraction,
          p_transcript: params.extraction.transcript,
          p_activity_summary: params.activitySummary,
          p_allow_name_upgrade:
            params.extraction.field_confidence.customer_name !== "low",
          p_allow_interest_fill:
            params.extraction.field_confidence.interest !== "low",
          p_allow_location_fill:
            params.extraction.field_confidence.location !== "low",
          p_allow_budget_fill:
            params.extraction.field_confidence.budget !== "low",
          p_allow_follow_up_fill:
            params.extraction.field_confidence.timeline !== "low",
          p_allow_priority_upgrade:
            params.extraction.field_confidence.overall !== "low",
        },
      );

      if (rpcErr) {
        const isStale = /stale worker token/i.test(rpcErr.message ?? "");
        return {
          ok: false,
          staleWorkerToken: isStale,
          error: rpcErr.message ?? "Unable to persist extracted lead.",
        };
      }

      const outcomeRow = (Array.isArray(rpcRows) ? rpcRows[0] : rpcRows) as
        | { lead_id?: string; matched_existing_lead?: boolean }
        | undefined;

      // Best-effort update of processing_stage = 'completed' when new column is present
      await admin
        .from("lead_capture_jobs")
        .update({ processing_stage: "completed" })
        .eq("id", params.jobId)
        .eq("status", "completed")
        .then(() => undefined, () => undefined);

      return {
        ok: true,
        leadId: outcomeRow?.lead_id ?? null,
        matchedExistingLead: Boolean(outcomeRow?.matched_existing_lead),
      };
    },
    finalizeAlreadyCompleted: async ({ jobId, workerToken: wt, completedAt }) => {
      await updateJobWithOptionalStageColumns(
        admin,
        jobId,
        wt,
        {
          status: "completed",
          locked_until: null,
          worker_token: null,
          completed_at: completedAt,
        },
        { processing_stage: "completed" },
      );
    },
    scheduleRetry: async ({
      jobId,
      workerToken: wt,
      nextRetryCount,
      nextRetryAtIso,
      category,
      message,
      stage,
    }) => {
      await updateJobWithOptionalStageColumns(
        admin,
        jobId,
        wt,
        {
          status: "queued",
          retry_count: nextRetryCount,
          next_retry_at: nextRetryAtIso,
          locked_until: null,
          worker_token: null,
          error_category: category,
          error_message: message,
        },
        { processing_stage: stage },
      );
    },
    markPermanentFailed: async ({
      jobId,
      workerToken: wt,
      nextRetryCount,
      category,
      message,
    }) => {
      await updateJobWithOptionalStageColumns(
        admin,
        jobId,
        wt,
        {
          status: "failed",
          retry_count: nextRetryCount,
          locked_until: null,
          worker_token: null,
          completed_at: new Date().toISOString(),
          error_category: category,
          error_message: message,
        },
        { processing_stage: "failed" },
      );
    },
  });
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
  const followUpBudgetMs = options?.followUpBudgetMs ?? 0;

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

      if (outcome === "completed" || outcome === "failed") {
        void sendFcmNotificationToUser({
          admin,
          userId: row.user_id,
          title:
            outcome === "completed"
              ? "Voice lead processed"
              : "Voice lead failed",
          body:
            outcome === "completed"
              ? "AI lead extraction finished. Open BizFlow to view the lead."
              : "Open BizFlow to inspect or retry the voice lead job.",
          data: {
            type: "lead_capture_job",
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
      completed,
      retried,
      failed,
    };
  }

  const first = await runSinglePass();
  if (!first.ok || first.retried === 0 || followUpBudgetMs <= 0) {
    return first;
  }

  // Bounded single follow-up pass for short retry backoffs while keeping
  // Postgres next_retry_at + SKIP LOCKED + cron/polling drain as the durable source of truth.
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
      Number(r.retry_count ?? 0) < Number(r.max_attempts ?? 6) &&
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

export function hasDueLeadCaptureJobs(
  rows: Pick<
    DbLeadCaptureJobRow,
    "status" | "retry_count" | "max_attempts" | "next_retry_at" | "locked_until"
  >[],
  nowMs = Date.now(),
): boolean {
  return rows.some((row) => {
    const retryCount = Number(row.retry_count ?? 0);
    const maxAttempts = Number(row.max_attempts ?? 6);
    if (retryCount >= maxAttempts) return false;

    if (row.status === "queued") {
      const nextTs = Date.parse(row.next_retry_at);
      return !Number.isFinite(nextTs) || nextTs <= nowMs;
    }

    if (row.status === "processing") {
      if (!row.locked_until) return true;
      const lockTs = Date.parse(row.locked_until);
      return !Number.isFinite(lockTs) || lockTs < nowMs;
    }

    return false;
  });
}

const LEAD_DRAIN_GLOBAL_KEY = "__businessOsLeadCaptureDrainPromise";

export async function triggerLeadCaptureDrainInBackground(options?: {
  limit?: number;
  leaseSeconds?: number;
  followUpBudgetMs?: number;
}): Promise<void> {
  const g = globalThis as Record<string, unknown>;
  if (g[LEAD_DRAIN_GLOBAL_KEY]) {
    try {
      await (g[LEAD_DRAIN_GLOBAL_KEY] as Promise<unknown>);
    } catch {
      // Ignore errors from in-flight drain
    }
    return;
  }

  const runPromise = drainLeadCaptureQueue(options)
    .catch((err) => {
      console.error(
        "[lead-capture-worker] Background drain failed:",
        err instanceof Error ? err.message : String(err),
      );
    })
    .finally(() => {
      delete g[LEAD_DRAIN_GLOBAL_KEY];
    });

  g[LEAD_DRAIN_GLOBAL_KEY] = runPromise;
  await runPromise;
}
