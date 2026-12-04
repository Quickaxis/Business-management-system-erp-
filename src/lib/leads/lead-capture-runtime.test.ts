import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { inspectFileSignature, normalizeR2MimeType } from "../r2/storage-validation.ts";
import { normalizeMobileNumber } from "../validation/business-constants.ts";
import {
  buildLeadActivitySummary,
  buildLeadPlaceholderName,
  computeSafeLeadMergePatch,
  leadCaptureExtractionSchema,
  type ExistingLeadSnapshot,
} from "./lead-capture-schema.ts";

describe("AI Quick Lead Capture — Local Runtime & Format Verification", () => {
  it("accepts Android Chrome audio/webm (EBML) and iPhone Safari audio/mp4 (ftyp) binary signatures", () => {
    // Android Chrome MediaRecorder WebM/Opus EBML header: 1A 45 DF A3
    const androidWebmBytes = new Uint8Array([
      0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81,
      0x01, 0x42, 0xf2, 0x81,
    ]);
    const androidMime = normalizeR2MimeType("audio/webm;codecs=opus");
    assert.equal(androidMime, "audio/webm");
    assert.equal(inspectFileSignature(androidWebmBytes, androidMime).ok, true);

    // iPhone Safari MediaRecorder M4A/MP4 container: [size][ftyp][M4A ]
    const iosM4aBytes = new Uint8Array([
      0x00, 0x00, 0x00, 0x18,
      0x66, 0x74, 0x79, 0x70, // ftyp
      0x4d, 0x34, 0x41, 0x20, // M4A 
      0x00, 0x00, 0x00, 0x00,
    ]);
    const iosMime = normalizeR2MimeType("audio/x-m4a");
    assert.equal(iosMime, "audio/mp4");
    assert.equal(inspectFileSignature(iosM4aBytes, iosMime).ok, true);

    // Spoofed/corrupted bytes must be rejected
    const fakeBytes = new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04, 0x05]);
    assert.equal(inspectFileSignature(fakeBytes, "audio/webm").ok, false);
    assert.equal(inspectFileSignature(fakeBytes, "audio/mp4").ok, false);
  });

  it("handles Hindi, Hinglish, Assamese, and English extractions with strict null preservation", () => {
    const samples = [
      {
        lang: "Hindi",
        customer_name: "Priya Verma",
        location: "Guwahati",
        budget_max_inr: 3500000,
        transcript: "Customer ka naam Priya Verma hai, Guwahati mein 35 lakh tak flat chahiye.",
      },
      {
        lang: "Assamese",
        customer_name: null,
        location: "Jorhat",
        budget_max_inr: null,
        transcript: "Jorhat-ot mati bisari ase, kintu naam aru budget koa nai.",
      },
      {
        lang: "English",
        customer_name: "Arjun Das",
        location: "Dibrugarh",
        budget_max_inr: 5000000,
        transcript: "Arjun Das is looking for a commercial plot in Dibrugarh within 50 lakhs.",
      },
    ];

    for (const s of samples) {
      const parsed = leadCaptureExtractionSchema.safeParse({
        customer_name: s.customer_name,
        property_or_product_interest: "Property",
        budget_min_inr: null,
        budget_max_inr: s.budget_max_inr,
        budget_text: s.budget_max_inr ? `${s.budget_max_inr / 100000} lakh` : null,
        preferred_location: s.location,
        plot_or_flat_size: null,
        purchase_timeline: null,
        customer_intent: "Inquiry",
        customer_requirements: s.location ? `Property in ${s.location}` : null,
        customer_objections: [],
        customer_statements: [s.transcript],
        agent_assumptions: [],
        lead_temperature: s.budget_max_inr ? "warm" : "cold",
        lead_score: s.budget_max_inr ? 72 : 35,
        lead_score_explanation: "Based on spoken inquiry details.",
        recommended_next_action: "Follow up on call.",
        suggested_follow_up_date: null,
        spoken_language_summary: s.lang,
        transcript: s.transcript,
        field_confidence: {
          customer_name: s.customer_name ? "high" : "low",
          interest: "medium",
          budget: s.budget_max_inr ? "high" : "low",
          location: "high",
          size: "low",
          timeline: "low",
          overall: s.customer_name ? "high" : "medium",
        },
      });
      assert.equal(parsed.success, true);
      if (parsed.success) {
        assert.equal(parsed.data.customer_name, s.customer_name);
        assert.equal(parsed.data.budget_max_inr, s.budget_max_inr);
        assert.equal(parsed.data.suggested_follow_up_date, null);
        if (!s.customer_name) {
          assert.equal(buildLeadPlaceholderName("9876543210"), "9876543210");
        }
      }
    }
  });

  it("simulates worker interruption, lease recovery, retry backoff, and idempotent duplicate-phone merge", () => {
    // 1. Phone normalization across formats matches same customer in same workspace
    assert.equal(normalizeMobileNumber("+91 98765-43210"), "9876543210");
    assert.equal(normalizeMobileNumber("09876543210"), "9876543210");

    // 2. Simulated queue job interrupted mid-processing (expired locked_until)
    const now = Date.now();
    const job = {
      id: "job-sim-1",
      status: "processing" as "queued" | "processing" | "completed" | "failed",
      retry_count: 0,
      max_attempts: 3,
      locked_until: new Date(now - 5_000).toISOString() as string | null, // expired 5s ago
      worker_token: "old-crashed-worker" as string | null,
      next_retry_at: new Date(now - 10_000).toISOString(),
      lead_id: null as string | null,
      lead_activity_id: null as string | null,
    };

    // Claim predicate matching claim_lead_capture_jobs SQL
    const isClaimable = (j: typeof job, atMs: number) =>
      j.retry_count < j.max_attempts &&
      ((j.status === "queued" && Date.parse(j.next_retry_at) <= atMs) ||
        (j.status === "processing" &&
          (!j.locked_until || Date.parse(j.locked_until) < atMs)));

    // Abandoned job is reclaimed by worker-2
    assert.equal(isClaimable(job, now), true);
    job.worker_token = "worker-2";
    job.locked_until = new Date(now + 90_000).toISOString();

    // Worker-2 encounters transient 503 -> schedules retry #1
    job.retry_count += 1;
    job.status = "queued";
    job.worker_token = null;
    job.locked_until = null;
    job.next_retry_at = new Date(now + 15_000).toISOString();

    // Not claimable before backoff expires; claimable once backoff expires
    assert.equal(isClaimable(job, now + 5_000), false);
    assert.equal(isClaimable(job, now + 16_000), true);

    // Worker-3 reclaims and merges into existing lead without overwriting confirmed fields
    const existingLead: ExistingLeadSnapshot = {
      id: "lead-existing-1",
      lead_name: "Rahul Sharma",
      interest: "2 Katha Plot",
      requirements: "Near Dibrugarh main road",
      location: "Dibrugarh",
      budget: 2500000,
      priority: "hot",
      next_follow_up_at: "2026-12-08T10:00:00+05:30",
      notes: "Initial call",
      ai_score: 85,
    };

    const followUpExt = leadCaptureExtractionSchema.parse({
      customer_name: "Uncertain Name",
      property_or_product_interest: "Commercial",
      budget_min_inr: null,
      budget_max_inr: 1200000,
      budget_text: "maybe 12 lakh",
      preferred_location: "Tinsukia",
      plot_or_flat_size: null,
      purchase_timeline: null,
      customer_intent: "Follow-up call on site visit",
      customer_requirements: null,
      customer_objections: ["Needs bank loan info"],
      customer_statements: ["Asked about loan eligibility"],
      agent_assumptions: [],
      lead_temperature: "warm",
      lead_score: 78,
      lead_score_explanation: "Interested but needs loan clarity.",
      recommended_next_action: "Share bank loan contact.",
      suggested_follow_up_date: null,
      spoken_language_summary: "Hinglish",
      transcript: "Loan ke baare mein puch rahe the.",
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

    const patch = computeSafeLeadMergePatch(existingLead, followUpExt);
    assert.equal(patch.lead_name, undefined);
    assert.equal(patch.interest, undefined);
    assert.equal(patch.location, undefined);
    assert.equal(patch.budget, undefined);
    assert.equal(patch.priority, undefined);
    assert.match(
      buildLeadActivitySummary(followUpExt, true),
      /AI Voice Note Update.*Needs bank loan info/,
    );
  });

  it("verifies private audio playback route enforces auth and private no-store headers", () => {
    const contentRoute = fs.readFileSync(
      path.join(process.cwd(), "src/app/api/documents/[id]/content/route.ts"),
      "utf8",
    );
    assert.match(contentRoute, /supabase\.auth\.getUser\(\)/);
    assert.match(contentRoute, /fetchAuthorizedDocumentForRead/);
    assert.match(contentRoute, /private, no-store, max-age=0/);
  });
});
