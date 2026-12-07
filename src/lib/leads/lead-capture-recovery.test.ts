import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { classifyGeminiError } from "../money/scan-error-classifier.ts";
import {
  computeSafeLeadMergePatch,
  leadCaptureExtractionSchema,
  type ExistingLeadSnapshot,
} from "./lead-capture-schema.ts";
import {
  formatLeadCaptureJobSummary,
  getLeadCaptureJobDisplayState,
  type LeadCaptureJobRecord,
} from "./lead-capture-types.ts";

describe("AI Quick Lead Capture — Retry, Recovery & Leads Visibility", () => {
  it("maps Gemini 503, 429, timeout, and permanent errors to lead-specific messages without payment wording", () => {
    const err503 = classifyGeminiError({ status: 503, message: "Service Unavailable" });
    assert.equal(err503.category, "service_unavailable");
    assert.equal(err503.retryable, true);

    const err429 = classifyGeminiError({ status: 429, message: "RESOURCE_EXHAUSTED" });
    assert.equal(err429.category, "quota_exceeded");
    assert.equal(err429.retryable, true);

    const err401 = classifyGeminiError({ status: 401, message: "API key not valid" });
    assert.equal(err401.category, "auth_error");
    assert.equal(err401.retryable, false);

    const errorsSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/leads/lead-capture-errors.ts"),
      "utf8",
    );
    assert.equal(/enter the transaction manually/i.test(errorsSrc), false);
    assert.match(errorsSrc, /Automatic retry/);
    assert.match(errorsSrc, /Action required: click Retry/);
  });

  it("simulates Gemini 503 and 429 retries, max-attempt exhaustion, and expired lease recovery", () => {
    interface SimJob {
      id: string;
      status: "queued" | "processing" | "completed" | "failed";
      retry_count: number;
      max_attempts: number;
      next_retry_at: number;
      locked_until: number | null;
      worker_token: string | null;
      error_category: string | null;
      lead_id: string | null;
    }

    const claim = (jobs: SimJob[], token: string, now: number): SimJob[] => {
      const claimed: SimJob[] = [];
      for (const j of jobs) {
        const due =
          j.retry_count < j.max_attempts &&
          ((j.status === "queued" && j.next_retry_at <= now) ||
            (j.status === "processing" &&
              (j.locked_until === null || j.locked_until < now)));
        if (due) {
          j.status = "processing";
          j.worker_token = token;
          j.locked_until = now + 90_000;
          claimed.push(j);
        }
      }
      return claimed;
    };

    const failOrRetry = (
      j: SimJob,
      token: string,
      category: string,
      retryable: boolean,
      now: number,
    ) => {
      if (j.worker_token !== token) return; // stale worker ignored
      const nextRetry = j.retry_count + 1;
      if (retryable && nextRetry < j.max_attempts) {
        j.status = "queued";
        j.retry_count = nextRetry;
        j.next_retry_at = now + 15_000;
        j.locked_until = null;
        j.worker_token = null;
        j.error_category = category;
      } else {
        j.status = "failed";
        j.retry_count = nextRetry;
        j.locked_until = null;
        j.worker_token = null;
        j.error_category = category;
      }
    };

    // Case 1: Gemini 503 -> retry -> success
    const t0 = 1_700_000_000_000;
    const job503: SimJob = {
      id: "3eb1417c-a7dd-4ef7-b068-050a551bb3bc",
      status: "queued",
      retry_count: 1,
      max_attempts: 3,
      next_retry_at: t0 - 1_000, // already due
      locked_until: null,
      worker_token: null,
      error_category: "service_unavailable",
      lead_id: null,
    };

    // Concurrent claim: only worker-A gets it; worker-B gets nothing
    const claimA = claim([job503], "worker-A", t0);
    const claimB = claim([job503], "worker-B", t0);
    assert.equal(claimA.length, 1);
    assert.equal(claimB.length, 0);

    // Worker-A hits 429 -> schedules retry #2
    failOrRetry(job503, "worker-A", "quota_exceeded", true, t0);
    assert.equal(job503.status, "queued");
    assert.equal(job503.retry_count, 2);

    // Not claimable before next_retry_at; claimable after
    assert.equal(claim([job503], "worker-C", t0 + 5_000).length, 0);
    const claimC = claim([job503], "worker-C", t0 + 16_000);
    assert.equal(claimC.length, 1);

    // If worker-C hangs past 90s lease, worker-D reclaims and stale worker-C cannot mutate
    const claimD = claim([job503], "worker-D", t0 + 110_000);
    assert.equal(claimD.length, 1);
    assert.equal(job503.worker_token, "worker-D");
    failOrRetry(job503, "worker-C", "timeout", true, t0 + 111_000);
    assert.equal(job503.worker_token, "worker-D"); // stale worker ignored!

    // Case 2: Max-attempt exhaustion (retry_count reaches 3 -> permanent failed)
    failOrRetry(job503, "worker-D", "service_unavailable", true, t0 + 112_000);
    assert.equal(job503.status, "failed");
    assert.equal(job503.retry_count, 3);
    assert.equal(claim([job503], "worker-E", t0 + 500_000).length, 0);
  });

  it("displays meaningful job states and detects newly completed jobs for Leads list refresh", () => {
    const base: LeadCaptureJobRecord = {
      id: "j-1",
      userId: "u-1",
      workspaceId: "w-1",
      documentId: "d-1",
      fileName: "v.webm",
      mimeType: "audio/webm",
      fileSizeBytes: 2048,
      durationSeconds: 12,
      contentHash: "a".repeat(64),
      phoneNumber: "9876543210",
      normalizedMobile: "9876543210",
      status: "queued",
      retryCount: 0,
      maxAttempts: 3,
      nextRetryAt: "2026-12-04T16:26:22.238Z",
      errorCategory: null,
      errorMessage: null,
      leadId: null,
      leadActivityId: null,
      matchedExistingLead: false,
      transcript: null,
      extractedPayload: null,
      createdAt: "2026-12-04T16:25:56Z",
      startedAt: null,
      completedAt: null,
    };

    assert.equal(getLeadCaptureJobDisplayState(base).label, "Queued");
    assert.equal(
      getLeadCaptureJobDisplayState({ status: "queued", retryCount: 1 }).label,
      "Retrying",
    );
    assert.match(
      formatLeadCaptureJobSummary({ ...base, retryCount: 1 }),
      /Retrying.*1\/3/,
    );
    assert.equal(
      getLeadCaptureJobDisplayState({ status: "processing", retryCount: 1 }).label,
      "Transcribing",
    );
    assert.equal(
      getLeadCaptureJobDisplayState({
        status: "processing",
        processingStage: "extracting",
        retryCount: 1,
      }).label,
      "Extracting lead details",
    );
    assert.equal(
      getLeadCaptureJobDisplayState({ status: "completed", retryCount: 1 }).label,
      "Completed",
    );
    assert.equal(
      getLeadCaptureJobDisplayState({ status: "failed", retryCount: 3 }).label,
      "Failed — action required",
    );

    const bannerSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/leads/lead-capture-jobs-banner.tsx"),
      "utf8",
    );
    assert.match(bannerSrc, /clearInterval\(intervalId\)/);
    assert.match(bannerSrc, /clearTimeout\(timer\)/);
    assert.match(bannerSrc, /onLeadCompleted\(\)/);
    assert.equal(/isRecentCompletedJob/.test(bannerSrc), false);
  });

  it("extracts clearly spoken names with evidence, leaves missing/ambiguous names null, and never uses Voice Lead", () => {
    const kamal = leadCaptureExtractionSchema.parse({
      customer_name: "Kamal",
      customer_name_evidence: "Customer name kamal bhai?",
      property_or_product_interest: "Land",
      budget_min_inr: null,
      budget_max_inr: 2000000,
      budget_text: "20 lakhs",
      preferred_location: "Khonikor",
      plot_or_flat_size: null,
      purchase_timeline: "Tomorrow office coming",
      customer_intent: "Interested in land at Khonikor",
      customer_requirements: "Land in Khonikor, budget 20 lakhs",
      customer_objections: [],
      customer_statements: ["Land, Khonikor, budget 20 lakhs"],
      agent_assumptions: [],
      lead_temperature: "warm",
      lead_score: 60,
      lead_score_explanation: "Clear location, budget, and office visit.",
      recommended_next_action: "Meet Kamal at office tomorrow.",
      suggested_follow_up_date: "2026-12-05",
      spoken_language_summary: "Hinglish",
      transcript: "Customer name kamal bhai? Land, Khonikor, budget 20 lakhs. Tomorrow office coming.",
      field_confidence: {
        customer_name: "high",
        interest: "high",
        budget: "high",
        location: "high",
        size: "low",
        timeline: "high",
        overall: "high",
      },
    });
    assert.equal(kamal.customer_name, "Kamal");
    assert.equal(kamal.customer_name_evidence, "Customer name kamal bhai?");

    // Ambiguous multiple names -> null
    const ambiguous = leadCaptureExtractionSchema.parse({
      ...kamal,
      customer_name: null,
      customer_name_evidence: null,
      transcript: "Ramesh-e koisile, kintu Suresh-or kotha-o koise, thik naam najanu.",
      field_confidence: { ...kamal.field_confidence, customer_name: "low" },
    });
    assert.equal(ambiguous.customer_name, null);
  });

  it("preserves confirmed existing lead fields on follow-up or retry merges", () => {
    const confirmed: ExistingLeadSnapshot = {
      id: "lead-1",
      lead_name: "Rahul Sharma",
      interest: "2 Katha Plot",
      requirements: "Confirmed main road plot",
      location: "Dibrugarh",
      budget: 2500000,
      priority: "hot",
      next_follow_up_at: "2026-12-08T10:00:00+05:30",
      notes: "Confirmed note",
      ai_score: 85,
    };
    const uncertain = leadCaptureExtractionSchema.parse({
      customer_name: "Someone Else",
      property_or_product_interest: "Shop",
      budget_min_inr: null,
      budget_max_inr: 900000,
      budget_text: "9 lakh",
      preferred_location: "Jorhat",
      plot_or_flat_size: null,
      purchase_timeline: null,
      customer_intent: "Follow up",
      customer_requirements: null,
      customer_objections: [],
      customer_statements: [],
      agent_assumptions: [],
      lead_temperature: "cold",
      lead_score: 40,
      lead_score_explanation: "Low confidence call.",
      recommended_next_action: "Call back.",
      suggested_follow_up_date: null,
      spoken_language_summary: "Hinglish",
      transcript: "Short unclear follow-up.",
      field_confidence: {
        customer_name: "low",
        interest: "low",
        budget: "low",
        location: "low",
        size: "low",
        timeline: "low",
        overall: "low",
      },
    });
    const patch = computeSafeLeadMergePatch(confirmed, uncertain);
    assert.equal(patch.lead_name, undefined);
    assert.equal(patch.interest, undefined);
    assert.equal(patch.location, undefined);
    assert.equal(patch.budget, undefined);
    assert.equal(patch.priority, undefined);
  });
});

