import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inspectFileSignature, normalizeR2MimeType } from "../r2/storage-validation.ts";
import {
  classifyProviderError,
  computeRetryDelayMs,
  LeadCapturePipelineError,
  parseRetryAfterMs,
} from "./lead-capture-errors.ts";
import {
  processLeadCaptureJobWithDeps,
  type DbLeadCaptureJobRow,
  type LeadCaptureWorkerDeps,
} from "./lead-capture-pipeline.ts";
import type { LeadCaptureExtraction } from "./lead-capture-schema.ts";
import {
  deduplicateVisibleLeadJobs,
  formatLeadCaptureJobSummary,
  getLeadCaptureJobDisplayState,
  sanitizeLeadCaptureJobErrorMessage,
  type LeadCaptureJobRecord,
} from "./lead-capture-types.ts";
import {
  isGeminiApiConfigured,
  transcribeAudioStageA,
} from "./lead-transcription.ts";
import {
  extractLeadFromTranscriptStageB,
  normalizeRawLeadExtractionJson,
  parseIndianCurrencyAmount,
} from "./lead-extraction.ts";

function makeJobRow(
  overrides: Partial<DbLeadCaptureJobRow> = {},
): DbLeadCaptureJobRow {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    user_id: "22222222-2222-4222-8222-222222222222",
    workspace_id: "33333333-3333-4333-8333-333333333333",
    document_id: "44444444-4444-4444-8444-444444444444",
    storage_object_key: "ws/audio_notes/note.webm",
    file_name: "note.webm",
    mime_type: "audio/webm",
    file_size_bytes: 120_000,
    duration_seconds: 18,
    content_hash: "abc123",
    phone_number: "+91 9876543210",
    normalized_mobile: "9876543210",
    status: "processing",
    processing_stage: "transcribing",
    transcript_provider: null,
    transcribed_at: null,
    retry_count: 0,
    max_attempts: 6,
    next_retry_at: "2026-12-07T15:00:00.000Z",
    locked_until: "2026-12-07T15:05:00.000Z",
    worker_token: "worker-1",
    started_at: "2026-12-07T15:00:00.000Z",
    completed_at: null,
    error_category: null,
    error_message: null,
    lead_id: null,
    lead_activity_id: null,
    matched_existing_lead: false,
    transcript: null,
    extracted_payload: null,
    created_at: "2026-12-07T15:00:00.000Z",
    updated_at: "2026-12-07T15:00:00.000Z",
    ...overrides,
  };
}

function makeSampleExtraction(
  transcript: string,
  overrides: Partial<LeadCaptureExtraction> = {},
): LeadCaptureExtraction {
  return {
    customer_name: "Kamal",
    customer_name_evidence: "Customer name Kamal bhai",
    property_or_product_interest: "Residential Plot",
    budget_min_inr: 2500000,
    budget_max_inr: 3000000,
    budget_text: "25-30 lakh",
    preferred_location: "Dibrugarh",
    preferred_locations: ["Dibrugarh"],
    landmarks_mentioned: [],
    land_type: null,
    legal_terms: [],
    plot_or_flat_size: "2 katha",
    purchase_timeline: "Next month",
    customer_intent: "Looking for residential plot in Dibrugarh",
    customer_requirements: "2 katha plot in Dibrugarh",
    customer_objections: [],
    customer_statements: [transcript],
    agent_assumptions: [],
    lead_temperature: "hot",
    lead_score: 84,
    lead_score_explanation: "Clear budget and locality.",
    recommended_next_action: "Schedule site visit.",
    suggested_follow_up_date: null,
    follow_up_time: null,
    office_visit_date: null,
    office_visit_time: null,
    site_visit_date: null,
    site_visit_time: null,
    meeting_date: null,
    meeting_time: null,
    payment_or_booking_date: null,
    structured_notes: ["2 katha residential plot in Dibrugarh"],
    spoken_language_summary: "Hinglish",
    transcript,
    field_confidence: {
      customer_name: "high",
      interest: "high",
      budget: "high",
      location: "high",
      size: "high",
      timeline: "medium",
      overall: "high",
    },
    ...overrides,
  };
}

function makePipelineHarness(overrides: Partial<LeadCaptureWorkerDeps> = {}) {
  const calls: string[] = [];
  const savedTranscripts: Array<{ transcript: string; provider: string }> = [];
  const retries: Array<{
    nextRetryCount: number;
    nextRetryAtIso: string;
    category: string;
    message: string;
    stage: string;
  }> = [];
  const failures: Array<{
    nextRetryCount: number;
    category: string;
    message: string;
  }> = [];
  const completions: Array<{
    leadId: string | null;
    matchedExistingLead: boolean;
  }> = [];

  const deps: LeadCaptureWorkerDeps = {
    verifyUserAndWorkspace: async () => {
      calls.push("verifyAuth");
      return { allowed: true };
    },
    downloadAudioBytes: async () => {
      calls.push("downloadAudio");
      return new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]);
    },
    transcribeAudio: async () => {
      calls.push("transcribeAudio");
      return {
        transcript: "Customer name Kamal bhai, Dibrugarh mein 2 katha plot chahiye 30 lakh budget.",
        provider: "gemini_stt",
        modelUsed: "gemini-3.5-flash",
        languageHints: ["hi", "hinglish", "en", "as"],
      };
    },
    saveTranscript: async (p) => {
      calls.push("saveTranscript");
      savedTranscripts.push({ transcript: p.transcript, provider: p.provider });
    },
    extractLead: async ({ transcript }) => {
      calls.push("extractLead");
      return {
        extraction: makeSampleExtraction(transcript),
        modelUsed: "gemini-2.5-flash",
      };
    },
    completeLeadJob: async () => {
      calls.push("completeLeadJob");
      completions.push({ leadId: "lead-1", matchedExistingLead: false });
      return { ok: true, leadId: "lead-1", matchedExistingLead: false };
    },
    finalizeAlreadyCompleted: async () => {
      calls.push("finalizeAlreadyCompleted");
    },
    scheduleRetry: async (p) => {
      calls.push(`scheduleRetry:${p.stage}`);
      retries.push(p);
    },
    markPermanentFailed: async (p) => {
      calls.push(`markPermanentFailed:${p.category}`);
      failures.push(p);
    },
    getIstDateIso: () => "2026-12-07",
    nowMs: () => 1_765_120_000_000,
    randomFn: () => 0.5, // neutral jitter (1.0x)
    logInfo: () => undefined,
    ...overrides,
  };

  return { deps, calls, savedTranscripts, retries, failures, completions };
}

describe("AI Voice Lead Two-Stage Pipeline — Transcription, Extraction, Retry & UI", () => {
  it("1. validates realistic WebM/Opus and M4A/OGG/MP3/WAV audio signatures and MIME normalization", () => {
    const webmMime = normalizeR2MimeType("audio/webm;codecs=opus");
    assert.equal(webmMime, "audio/webm");
    assert.equal(
      inspectFileSignature(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01]), webmMime).ok,
      true,
    );

    const mp4Mime = normalizeR2MimeType("audio/x-m4a");
    assert.equal(mp4Mime, "audio/mp4");
    assert.equal(
      inspectFileSignature(
        new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]),
        mp4Mime,
      ).ok,
      true,
    );

    assert.equal(
      inspectFileSignature(new Uint8Array([0x4f, 0x67, 0x67, 0x53]), "audio/ogg").ok,
      true,
    );
    assert.equal(
      inspectFileSignature(new Uint8Array([0x49, 0x44, 0x33, 0x03]), "audio/mpeg").ok,
      true,
    );
    assert.equal(
      inspectFileSignature(
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]),
        "audio/wav",
      ).ok,
      true,
    );
    assert.equal(
      inspectFileSignature(new Uint8Array([0x00, 0x01, 0x02, 0x03]), "audio/webm").ok,
      false,
    );
  });

  it("1a. uses gemini-3.5-flash with GEMINI_API_KEY only, tries gemini-3.5-flash-lite fallback on empty/503, and handles 404", async () => {
    assert.equal(isGeminiApiConfigured({}), false);
    assert.equal(isGeminiApiConfigured({ GEMINI_API_KEY: "test-gemini-key" }), true);

    const modelsCalled: string[] = [];
    let capturedBase64 = "";
    let capturedMime = "";
    const res = await transcribeAudioStageA(
      {
        audioBytes: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]),
        mimeType: "audio/webm",
        durationSeconds: 15,
      },
      {
        env: { GEMINI_API_KEY: "test-gemini-key" },
        generateFn: async ({ model, base64Audio, mimeType }) => {
          modelsCalled.push(model);
          capturedBase64 = base64Audio;
          capturedMime = mimeType;
          if (model === "gemini-3.5-flash") {
            throw Object.assign(new Error("Service Unavailable"), { status: 503 });
          }
          return "Customer ka naam Rahul hai, Dibrugarh mein plot chahiye.";
        },
      },
    );

    assert.deepEqual(modelsCalled, ["gemini-3.5-flash", "gemini-3.5-flash-lite"]);
    assert.equal(res.provider, "gemini_stt_fallback");
    assert.equal(res.modelUsed, "gemini-3.5-flash-lite");
    assert.equal(capturedMime, "audio/webm");
    assert.equal(capturedBase64, Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).toString("base64"));

    // Empty primary response tries fallback before failing
    const emptyModels: string[] = [];
    const fallbackOnEmpty = await transcribeAudioStageA(
      {
        audioBytes: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]),
        mimeType: "audio/webm",
        durationSeconds: 5,
      },
      {
        env: { GEMINI_API_KEY: "test-gemini-key" },
        generateFn: async ({ model }) => {
          emptyModels.push(model);
          return model === "gemini-3.5-flash" ? "   " : "Kamal bhai called.";
        },
      },
    );
    assert.deepEqual(emptyModels, ["gemini-3.5-flash", "gemini-3.5-flash-lite"]);
    assert.equal(fallbackOnEmpty.transcript, "Kamal bhai called.");

    // 404 model_unavailable is classified non-retryable
    const err404 = classifyProviderError(
      Object.assign(new Error("models/foo is not found"), { status: 404 }),
      "stt",
    );
    assert.equal(err404.category, "model_unavailable");
    assert.equal(err404.retryable, false);
  });

  it("1b. normalizes INR amounts and raw Gemini JSON output before Zod validation without logging transcript", async () => {
    assert.equal(parseIndianCurrencyAmount("₹20 lakh"), 2_000_000);
    assert.equal(parseIndianCurrencyAmount("20,00,000"), 2_000_000);
    assert.equal(parseIndianCurrencyAmount("25 lacs"), 2_500_000);
    assert.equal(parseIndianCurrencyAmount("1.5 cr"), 15_000_000);

    const transcript = "Customer name Kamal bhai, 25 lakh budget Dibrugarh.";
    const normalized = normalizeRawLeadExtractionJson(
      [
        {
          customer_name: "Kamal",
          property_or_product_interest: "Plot",
          budget_min_inr: "₹20 lakh",
          budget_max_inr: "25 lacs",
          budget_text: "20-25 lakh",
          preferred_location: "Dibrugarh",
          plot_or_flat_size: null,
          purchase_timeline: null,
          customer_intent: "Plot inquiry",
          customer_requirements: "Plot in Dibrugarh",
          customer_objections: "None",
          customer_statements: transcript,
          agent_assumptions: [],
          lead_temperature: "HOT",
          lead_score: "88",
          lead_score_explanation: "Clear budget.",
          recommended_next_action: "Call back.",
          suggested_follow_up_date: null,
          spoken_language_summary: "Hinglish",
          field_confidence: { customer_name: "HIGH" },
        },
      ],
      transcript,
    );

    const loggedPaths: string[][] = [];
    const { extraction, modelUsed } = await extractLeadFromTranscriptStageB(
      {
        transcript,
        referenceDateIso: "2026-12-07",
        apiKey: "mock-key",
      },
      {
        generateTextJsonFn: async ({ model }) => {
          assert.equal(model, "gemini-3.5-flash-lite");
          return "```json\n" + JSON.stringify(normalized) + "\n```";
        },
        logValidationPaths: (paths) => loggedPaths.push(paths),
      },
    );

    assert.equal(modelUsed, "gemini-3.5-flash-lite");
    assert.equal(extraction.budget_min_inr, 2_000_000);
    assert.equal(extraction.budget_max_inr, 2_500_000);
    assert.equal(extraction.lead_temperature, "hot");
    assert.equal(extraction.lead_score, 88);
    assert.equal(loggedPaths.length, 0);

    // Invalid schema logs ONLY paths without transcript/audio
    await assert.rejects(
      () =>
        extractLeadFromTranscriptStageB(
          {
            transcript: "Sensitive customer secret transcript",
            referenceDateIso: "2026-12-07",
            apiKey: "mock-key",
            fallbackModel: null,
          },
          {
            generateTextJsonFn: async () =>
              JSON.stringify({ customer_name: "x".repeat(200) }),
            logValidationPaths: (paths) => loggedPaths.push(paths),
          },
        ),
      /did not match/i,
    );
    assert.equal(loggedPaths.length, 1);
    assert.equal(
      JSON.stringify(loggedPaths[0]).includes("Sensitive customer"),
      false,
    );
  });

  it("2. handles Hindi and Hinglish transcripts in Stage B text-only extraction", async () => {
    const hinglish =
      "Customer ka naam Priya Verma hai, Khanikar mein 25 lakh tak residential plot chahiye.";
    const { extraction } = await extractLeadFromTranscriptStageB(
      {
        transcript: hinglish,
        referenceDateIso: "2026-12-07",
        apiKey: "mock-key",
      },
      {
        generateTextJsonFn: async () =>
          JSON.stringify(
            makeSampleExtraction(hinglish, {
              customer_name: "Priya Verma",
              preferred_location: "Khanikar",
              preferred_locations: ["Khanikar"],
              budget_max_inr: 2500000,
              spoken_language_summary: "Hindi / Hinglish",
            }),
          ),
      },
    );

    assert.equal(extraction.customer_name, "Priya Verma");
    assert.equal(extraction.preferred_location, "Khanikar");
    assert.equal(extraction.transcript, hinglish);
  });

  it("3. handles Assamese transcripts in Stage B while preserving verbatim transcript", async () => {
    const assamese =
      "Jorhat-ot 3 katha mati bisari ase, naam Arjun Das, budget 40 lakh.";
    const { extraction } = await extractLeadFromTranscriptStageB(
      {
        transcript: assamese,
        referenceDateIso: "2026-12-07",
        apiKey: "mock-key",
      },
      {
        generateTextJsonFn: async () =>
          JSON.stringify(
            makeSampleExtraction(assamese, {
              customer_name: "Arjun Das",
              preferred_location: "Jorhat",
              preferred_locations: ["Jorhat"],
              budget_max_inr: 4000000,
              spoken_language_summary: "Assamese",
            }),
          ),
      },
    );

    assert.equal(extraction.customer_name, "Arjun Das");
    assert.equal(extraction.transcript, assamese);
    assert.equal(extraction.spoken_language_summary, "Assamese");
  });

  it("4. handles Gemini 503 temporary overload by scheduling retry without losing persisted transcript", async () => {
    const { deps, calls, savedTranscripts, retries, failures } =
      makePipelineHarness({
        extractLead: async () => {
          calls.push("extractLead:503");
          throw Object.assign(new Error("Service Unavailable"), { status: 503 });
        },
      });

    const outcome = await processLeadCaptureJobWithDeps(
      makeJobRow(),
      "worker-1",
      deps,
    );

    assert.equal(outcome, "retried");
    assert.equal(savedTranscripts.length, 1);
    assert.equal(retries.length, 1);
    assert.equal(retries[0].category, "service_unavailable");
    assert.equal(retries[0].stage, "extracting");
    assert.equal(failures.length, 0);
  });

  it("5. handles Gemini 429 rate limiting with retry scheduling", async () => {
    const { deps, retries } = makePipelineHarness({
      extractLead: async () => {
        throw Object.assign(new Error("RESOURCE_EXHAUSTED"), { status: 429 });
      },
    });

    const outcome = await processLeadCaptureJobWithDeps(
      makeJobRow({ transcript: "Existing transcript" }),
      "worker-1",
      deps,
    );

    assert.equal(outcome, "retried");
    assert.equal(retries[0].category, "quota_exceeded");
    assert.match(retries[0].message, /Automatic retry 1\/6 scheduled/);
  });

  it("6. respects Retry-After headers and applies exponential backoff with jitter", () => {
    const retryAfterSec = parseRetryAfterMs({
      headers: new Headers({ "Retry-After": "45" }),
    });
    assert.equal(retryAfterSec, 45_000);

    const delayRespectingHeader = computeRetryDelayMs({
      retryCount: 0,
      retryAfterMs: retryAfterSec,
      randomFn: () => 0.5,
    });
    assert.equal(delayRespectingHeader, 45_000);

    const jitterLow = computeRetryDelayMs({
      retryCount: 1,
      randomFn: () => 0,
    });
    const jitterHigh = computeRetryDelayMs({
      retryCount: 1,
      randomFn: () => 1,
    });
    assert.equal(jitterLow, 24_000);
    assert.equal(jitterHigh, 36_000);
  });

  it("7. handles transcription provider outage (503 retryable) and missing config (permanent stt_config_error)", async () => {
    const { deps, retries } = makePipelineHarness({
      transcribeAudio: async () => {
        throw Object.assign(new Error("STT backend 503"), {
          status: 503,
          headers: new Headers({ "Retry-After": "30" }),
        });
      },
    });

    const outcome = await processLeadCaptureJobWithDeps(
      makeJobRow(),
      "worker-1",
      deps,
    );
    assert.equal(outcome, "retried");
    assert.equal(retries[0].category, "service_unavailable");
    assert.equal(retries[0].stage, "queued");
    assert.equal(
      retries[0].nextRetryAtIso,
      new Date(1_765_120_000_000 + 30_000).toISOString(),
    );

    await assert.rejects(
      () =>
        transcribeAudioStageA(
          {
            audioBytes: new Uint8Array([1, 2, 3]),
            mimeType: "audio/webm",
            durationSeconds: 5,
          },
          { env: {} },
        ),
      (err: unknown) =>
        err instanceof LeadCapturePipelineError &&
        err.category === "config_error" &&
        err.retryable === false,
    );
  });

  it("8. handles worker crash / stale worker token cleanly without duplicating completion", async () => {
    const { deps, retries, failures } = makePipelineHarness({
      completeLeadJob: async () => ({
        ok: false,
        staleWorkerToken: true,
        error: "stale worker token",
      }),
    });

    const outcome = await processLeadCaptureJobWithDeps(
      makeJobRow({ transcript: "Saved transcript" }),
      "expired-worker",
      deps,
    );

    assert.equal(outcome, "failed");
    assert.equal(retries.length, 0);
    assert.equal(failures.length, 0);
  });

  it("9. retries after failed extraction without repeating audio download or transcription", async () => {
    const { deps, calls } = makePipelineHarness();

    const outcome = await processLeadCaptureJobWithDeps(
      makeJobRow({
        retry_count: 2,
        processing_stage: "extracting",
        transcript: "Already transcribed text from Stage A",
        transcript_provider: "google_stt",
      }),
      "worker-2",
      deps,
    );

    assert.equal(outcome, "completed");
    assert.equal(calls.includes("downloadAudio"), false);
    assert.equal(calls.includes("transcribeAudio"), false);
    assert.equal(calls.includes("saveTranscript"), false);
    assert.deepEqual(calls, ["verifyAuth", "extractLead", "completeLeadJob"]);
  });

  it("10. preserves duplicate-phone existing lead matching from atomic completion", async () => {
    let matchedFlag = false;
    const { deps } = makePipelineHarness({
      completeLeadJob: async () => ({
        ok: true,
        leadId: "existing-lead-99",
        matchedExistingLead: true,
      }),
      logInfo: (_event, payload) => {
        matchedFlag = Boolean(payload.matchedExistingLead);
      },
    });

    const outcome = await processLeadCaptureJobWithDeps(
      makeJobRow({ transcript: "Follow-up call transcript" }),
      "worker-1",
      deps,
    );

    assert.equal(outcome, "completed");
    assert.equal(matchedFlag, true);
  });

  it("11. prevents duplicate job completion when lead_id and lead_activity_id are already linked", async () => {
    const { deps, calls } = makePipelineHarness();

    const outcome = await processLeadCaptureJobWithDeps(
      makeJobRow({
        lead_id: "lead-1",
        lead_activity_id: "act-1",
      }),
      "worker-1",
      deps,
    );

    assert.equal(outcome, "completed");
    assert.deepEqual(calls, ["finalizeAlreadyCompleted"]);
  });

  it("12. rejects missing or empty transcript permanently without retry", async () => {
    await assert.rejects(
      () =>
        extractLeadFromTranscriptStageB({
          transcript: "   ",
          referenceDateIso: "2026-12-07",
          apiKey: "mock-key",
        }),
      (err: unknown) => {
        const classified = classifyProviderError(err, "extraction");
        return (
          classified.category === "invalid_transcript" &&
          classified.retryable === false
        );
      },
    );
  });

  it("13. marks permanently invalid audio as failed immediately and never claims retry scheduled", async () => {
    const { deps, retries, failures } = makePipelineHarness({
      transcribeAudio: async () => {
        throw new LeadCapturePipelineError(
          "No speech could be transcribed from this voice recording.",
          { category: "invalid_audio", retryable: false, upstreamStatus: 400 },
        );
      },
    });

    const outcome = await processLeadCaptureJobWithDeps(
      makeJobRow(),
      "worker-1",
      deps,
    );

    assert.equal(outcome, "failed");
    assert.equal(retries.length, 0);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].category, "invalid_audio");
    assert.equal(/Retry scheduled automatically/i.test(failures[0].message), false);
    assert.match(failures[0].message, /Action required: click Retry/i);
  });

  it("14. renders accurate UI states for uploaded, queued, transcribing, extracting, retrying, completed, and failed", () => {
    const base: LeadCaptureJobRecord = {
      id: "job-ui",
      userId: "user-1",
      workspaceId: "ws-1",
      documentId: "doc-1",
      fileName: "note.webm",
      mimeType: "audio/webm",
      fileSizeBytes: 50000,
      durationSeconds: 10,
      contentHash: "hash",
      phoneNumber: "+91 9876543210",
      normalizedMobile: "9876543210",
      status: "queued",
      processingStage: "uploaded",
      retryCount: 0,
      maxAttempts: 6,
      nextRetryAt: "2026-12-07T15:05:00.000Z",
      errorCategory: null,
      errorMessage: null,
      leadId: null,
      leadActivityId: null,
      matchedExistingLead: false,
      transcript: null,
      extractedPayload: null,
      createdAt: "2026-12-07T15:00:00.000Z",
      startedAt: null,
      completedAt: null,
    };

    assert.equal(getLeadCaptureJobDisplayState(base).label, "Uploaded");
    assert.equal(
      getLeadCaptureJobDisplayState({ ...base, processingStage: "queued" }).label,
      "Queued",
    );
    assert.equal(
      getLeadCaptureJobDisplayState({
        ...base,
        status: "processing",
        processingStage: "transcribing",
      }).label,
      "Transcribing",
    );
    assert.equal(
      getLeadCaptureJobDisplayState({
        ...base,
        status: "processing",
        processingStage: "extracting",
        transcript: "Hello",
      }).label,
      "Extracting",
    );
    assert.equal(
      getLeadCaptureJobDisplayState({
        ...base,
        status: "queued",
        retryCount: 2,
      }).label,
      "Retrying",
    );
    assert.match(
      formatLeadCaptureJobSummary({ ...base, status: "queued", retryCount: 2 }),
      /Retrying \+91 9876543210 \(attempt 2\/6 · next retry at/i,
    );
    assert.equal(
      getLeadCaptureJobDisplayState({ status: "completed", retryCount: 1 }).label,
      "Completed",
    );
    assert.equal(
      getLeadCaptureJobDisplayState({
        ...base,
        status: "failed",
        retryCount: 6,
      }).label,
      "Failed — action required",
    );

    // Deduplicate stale jobs sharing the same contentHash
    const deduped = deduplicateVisibleLeadJobs([
      { ...base, id: "newer-job", status: "queued", retryCount: 1 },
      { ...base, id: "stale-failed", status: "failed", retryCount: 3 },
    ]);
    assert.equal(deduped.length, 1);
    assert.equal(deduped[0].id, "newer-job");

    // Legacy failed row with old misleading text must never show "Retry scheduled automatically"
    const sanitized = sanitizeLeadCaptureJobErrorMessage({
      status: "failed",
      retryCount: 3,
      nextRetryAt: "2026-12-07T15:05:00.000Z",
      errorMessage:
        "Gemini AI is temporarily experiencing high demand. Retry scheduled automatically.",
    });
    assert.equal(/Retry scheduled automatically/i.test(sanitized ?? ""), false);
    assert.equal(
      sanitized,
      "Gemini AI is temporarily experiencing high demand.",
    );
  });
});
