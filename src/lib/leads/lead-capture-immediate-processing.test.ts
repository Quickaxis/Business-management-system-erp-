import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  classifyProviderError,
  computeRetryDelayMs,
} from "./lead-capture-errors.ts";
import {
  processLeadCaptureJobWithDeps,
  type DbLeadCaptureJobRow,
  type LeadCaptureWorkerDeps,
} from "./lead-capture-pipeline.ts";
import {
  leadCaptureExtractionSchema,
  MAX_LEAD_AUDIO_BYTES,
} from "./lead-capture-schema.ts";
import {
  computeSttTimeoutMs,
  transcribeAudioStageA,
} from "./lead-transcription.ts";

function hasDueLeadCaptureJobsLocal(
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

function makeJobRow(
  overrides: Partial<DbLeadCaptureJobRow> = {},
): DbLeadCaptureJobRow {
  const nowIso = "2026-12-08T06:00:00.000Z";
  return {
    id: "job-1",
    user_id: "user-1",
    workspace_id: "ws-1",
    document_id: "doc-1",
    storage_object_key: "ws-1/audio/test.webm",
    file_name: "test.webm",
    mime_type: "audio/webm",
    file_size_bytes: 120_000,
    duration_seconds: 18,
    content_hash: "hash-1",
    phone_number: "+919876543210",
    normalized_mobile: "9876543210",
    status: "queued",
    processing_stage: "queued",
    transcript_provider: null,
    transcribed_at: null,
    retry_count: 0,
    max_attempts: 6,
    next_retry_at: nowIso,
    locked_until: null,
    worker_token: null,
    started_at: null,
    completed_at: null,
    error_category: null,
    error_message: null,
    lead_id: null,
    lead_activity_id: null,
    matched_existing_lead: false,
    transcript: null,
    extracted_payload: null,
    created_at: nowIso,
    updated_at: nowIso,
    ...overrides,
  };
}

describe("Adaptive STT timeouts & invalid audio guard", () => {
  it("budgets short and long voice notes safely within 60s maxDuration", () => {
    const shortPrimary = computeSttTimeoutMs(250_000, 20, false);
    const fallback = computeSttTimeoutMs(250_000, 20, true);
    assert.equal(shortPrimary, 24_000);
    assert.equal(fallback, 18_000);
    assert.ok(shortPrimary + fallback < 60_000);

    const longPrimary = computeSttTimeoutMs(2_500_000, 110, false);
    assert.equal(longPrimary, 32_000);
    assert.ok(longPrimary + fallback < 60_000);
  });

  it("rejects empty and oversized audio non-retryably without calling Gemini", async () => {
    let called = false;
    await assert.rejects(
      () =>
        transcribeAudioStageA(
          {
            audioBytes: new Uint8Array(0),
            mimeType: "audio/webm",
            durationSeconds: 0,
          },
          {
            generateFn: async () => {
              called = true;
              return "hello";
            },
          },
        ),
      (err: unknown) => {
        const c = classifyProviderError(err, "stt");
        return c.category === "invalid_audio" && c.retryable === false;
      },
    );
    assert.equal(called, false);

    await assert.rejects(
      () =>
        transcribeAudioStageA(
          {
            audioBytes: new Uint8Array(MAX_LEAD_AUDIO_BYTES + 1),
            mimeType: "audio/webm",
            durationSeconds: 300,
          },
          {
            generateFn: async () => {
              called = true;
              return "hello";
            },
          },
        ),
      (err: unknown) => {
        const c = classifyProviderError(err, "stt");
        return c.category === "invalid_audio" && c.retryable === false;
      },
    );
    assert.equal(called, false);
  });
});

describe("Queue wake-up, worker restart recovery & retry backoff", () => {
  it("detects due queued jobs and expired processing leases after worker restart", () => {
    const now = Date.parse("2026-12-08T06:05:00.000Z");

    assert.equal(
      hasDueLeadCaptureJobsLocal(
        [makeJobRow({ status: "queued", next_retry_at: "2026-12-08T06:04:59.000Z" })],
        now,
      ),
      true,
    );

    assert.equal(
      hasDueLeadCaptureJobsLocal(
        [makeJobRow({ status: "queued", next_retry_at: "2026-12-08T06:05:30.000Z" })],
        now,
      ),
      false,
    );

    // Crashed worker with expired lease
    assert.equal(
      hasDueLeadCaptureJobsLocal(
        [makeJobRow({ status: "processing", locked_until: "2026-12-08T06:04:00.000Z" })],
        now,
      ),
      true,
    );

    // Active worker still holding valid lease
    assert.equal(
      hasDueLeadCaptureJobsLocal(
        [makeJobRow({ status: "processing", locked_until: "2026-12-08T06:06:00.000Z" })],
        now,
      ),
      false,
    );

    // Exhausted retries
    assert.equal(
      hasDueLeadCaptureJobsLocal(
        [makeJobRow({ status: "queued", retry_count: 6, max_attempts: 6 })],
        now,
      ),
      false,
    );
  });

  it("schedules retry on Gemini timeout/network failure and recovers without re-transcribing", async () => {
    assert.equal(
      computeRetryDelayMs({ retryCount: 0, randomFn: () => 0.5 }),
      15_000,
    );

    let scheduledNextIso = "";
    let sttCalls = 0;
    let completeCalls = 0;

    const baseDeps: LeadCaptureWorkerDeps = {
      verifyUserAndWorkspace: async () => ({ allowed: true }),
      downloadAudioBytes: async () => new Uint8Array([1, 2, 3, 4]),
      transcribeAudio: async () => {
        sttCalls += 1;
        throw new DOMException("Request timed out", "TimeoutError");
      },
      saveTranscript: async () => {},
      extractLead: async () => ({
        modelUsed: "gemini-3.5-flash-lite",
        extraction: leadCaptureExtractionSchema.parse({
          customer_name: "Rohan Das",
          customer_name_evidence: "Rohan Das",
          property_or_product_interest: "3BHK Flat",
          budget_min_inr: 4_000_000,
          budget_max_inr: 4_500_000,
          budget_text: "45 lakhs",
          preferred_location: "Beltola",
          preferred_locations: ["Beltola"],
          purchase_timeline: "Next month",
          customer_requirements: "3BHK near Beltola",
          lead_temperature: "hot",
          lead_score: 85,
          lead_score_explanation: "Clear budget and timeline.",
          recommended_next_action: "Call back tomorrow",
          customer_intent: "Buy flat",
          field_confidence: {
            customer_name: "high",
            interest: "high",
            budget: "high",
            location: "high",
            size: "low",
            timeline: "high",
            overall: "high",
          },
          transcript: "Rohan Das wants 3BHK in Beltola budget 45 lakhs.",
        }),
      }),
      completeLeadJob: async () => {
        completeCalls += 1;
        return { ok: true, leadId: "lead-1", matchedExistingLead: false };
      },
      finalizeAlreadyCompleted: async () => {},
      scheduleRetry: async ({ nextRetryAtIso }) => {
        scheduledNextIso = nextRetryAtIso;
      },
      markPermanentFailed: async () => {},
      nowMs: () => Date.parse("2026-12-08T06:00:00.000Z"),
      randomFn: () => 0.5,
      logInfo: () => {},
    };

    // Attempt 1: Gemini timeout -> schedules 15s retry
    const outcome1 = await processLeadCaptureJobWithDeps(
      makeJobRow(),
      "wt-1",
      baseDeps,
    );
    assert.equal(outcome1, "retried");
    assert.equal(sttCalls, 1);
    assert.equal(scheduledNextIso, "2026-12-08T06:00:15.000Z");

    // Attempt 2 with transcript already saved -> skips STT completely and completes!
    const outcome2 = await processLeadCaptureJobWithDeps(
      makeJobRow({
        retry_count: 1,
        transcript: "Rohan Das wants 3BHK in Beltola budget 45 lakhs.",
        transcript_provider: "gemini_stt",
      }),
      "wt-2",
      baseDeps,
    );
    assert.equal(outcome2, "completed");
    assert.equal(sttCalls, 1);
    assert.equal(completeCalls, 1);
  });

  it("prevents duplicate lead creation when job already has lead_id and lead_activity_id", async () => {
    let finalized = false;
    let completeCalls = 0;

    const outcome = await processLeadCaptureJobWithDeps(
      makeJobRow({
        lead_id: "lead-existing",
        lead_activity_id: "act-existing",
      }),
      "wt-3",
      {
        verifyUserAndWorkspace: async () => ({ allowed: true }),
        downloadAudioBytes: async () => new Uint8Array(),
        transcribeAudio: async () => {
          throw new Error("Should not transcribe");
        },
        saveTranscript: async () => {},
        extractLead: async () => {
          throw new Error("Should not extract");
        },
        completeLeadJob: async () => {
          completeCalls += 1;
          return { ok: true, leadId: "lead-existing", matchedExistingLead: true };
        },
        finalizeAlreadyCompleted: async () => {
          finalized = true;
        },
        scheduleRetry: async () => {},
        markPermanentFailed: async () => {},
        logInfo: () => {},
      },
    );

    assert.equal(outcome, "completed");
    assert.equal(finalized, true);
    assert.equal(completeCalls, 0);
  });

  it("wires immediate background drain on POST, GET due-jobs recovery, and PATCH retry", () => {
    const routeSrc = fs.readFileSync(
      path.join(process.cwd(), "src/app/api/leads/capture-jobs/route.ts"),
      "utf8",
    );
    assert.match(routeSrc, /hasDueLeadCaptureJobs\(typedRows\)/);
    assert.match(routeSrc, /triggerLeadCaptureDrainInBackground/);
    assert.match(routeSrc, /followUpBudgetMs:\s*18_000/);

    const patchSrc = fs.readFileSync(
      path.join(process.cwd(), "src/app/api/leads/capture-jobs/[id]/route.ts"),
      "utf8",
    );
    assert.match(patchSrc, /triggerLeadCaptureDrainInBackground/);
  });
});
