import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  buildLeadActivitySummary,
  buildLeadPlaceholderName,
  computeSafeLeadMergePatch,
  isPlaceholderLeadName,
  leadCaptureExtractionSchema,
  normalizeLeadCaptureModelOutput,
  type ExistingLeadSnapshot,
} from "./lead-capture-schema.ts";
import { formatLeadCaptureJobSummary, type LeadCaptureJobRecord } from "./lead-capture-types.ts";

describe("AI Quick Lead Capture Schema & Merge Rules", () => {
  it("validates Hinglish/Assamese voice extraction and preserves proper nouns", () => {
    const parsed = leadCaptureExtractionSchema.safeParse({
      customer_name: "Rahul Sharma",
      property_or_product_interest: "Residential Plot",
      budget_min_inr: 2000000,
      budget_max_inr: 2500000,
      budget_text: "20-25 lakh",
      preferred_location: "Dibrugarh",
      plot_or_flat_size: "2 katha",
      purchase_timeline: "Within 2 months",
      customer_intent: "Looking to buy a residential plot for home construction",
      customer_requirements: "2 katha plot near main road in Dibrugarh",
      customer_objections: ["Wants clear patta verification"],
      customer_statements: ["Customer wants 2 katha plot in Dibrugarh"],
      agent_assumptions: ["Likely ready for site visit this weekend"],
      lead_temperature: "hot",
      lead_score: 88,
      lead_score_explanation: "Clear size, location, and near-term purchase intent.",
      recommended_next_action: "Share Dibrugarh 2 katha plot options and schedule site visit.",
      suggested_follow_up_date: "2026-12-06",
      spoken_language_summary: "Hinglish",
      transcript:
        "Customer ka naam Rahul Sharma hai. Isko Dibrugarh mein 2 katha plot chahiye.",
      field_confidence: {
        customer_name: "high",
        interest: "high",
        budget: "medium",
        location: "high",
        size: "high",
        timeline: "medium",
        overall: "high",
      },
    });

    assert.equal(parsed.success, true);
    if (!parsed.success) return;
    assert.equal(parsed.data.customer_name, "Rahul Sharma");
    assert.equal(parsed.data.preferred_location, "Dibrugarh");
    assert.equal(parsed.data.plot_or_flat_size, "2 katha");
    assert.equal(parsed.data.lead_temperature, "hot");
  });

  it("coerces unmentioned or 'unknown'/'null' customer names and missing dates to null", () => {
    const parsed = leadCaptureExtractionSchema.safeParse({
      customer_name: "unknown",
      property_or_product_interest: "null",
      budget_min_inr: null,
      budget_max_inr: null,
      budget_text: "N/A",
      preferred_location: null,
      plot_or_flat_size: null,
      purchase_timeline: null,
      customer_intent: "General inquiry",
      customer_requirements: null,
      customer_objections: [],
      customer_statements: ["Asked for available plots"],
      agent_assumptions: [],
      lead_temperature: "cold",
      lead_score: 30,
      lead_score_explanation: "No budget, location, or timeline shared yet.",
      recommended_next_action: "Call back to qualify location and budget.",
      suggested_follow_up_date: "next week",
      spoken_language_summary: "Assamese + English",
      transcript: "Customer-e plot-or kotha xudhise, kintu naam koa nai.",
      field_confidence: {
        customer_name: "low",
        interest: "medium",
        budget: "low",
        location: "low",
        size: "low",
        timeline: "low",
        overall: "low",
      },
    });

    assert.equal(parsed.success, true);
    if (!parsed.success) return;
    assert.equal(parsed.data.customer_name, null);
    assert.equal(parsed.data.property_or_product_interest, null);
    assert.equal(parsed.data.budget_text, null);
    assert.equal(parsed.data.suggested_follow_up_date, null);
    assert.equal(
      buildLeadPlaceholderName("+91 9876543210"),
      "+91 9876543210",
    );
    assert.equal(isPlaceholderLeadName("+91 9876543210"), true);
    assert.equal(isPlaceholderLeadName("Voice Lead (+91 9876543210)"), true);
    assert.equal(isPlaceholderLeadName("Rahul Sharma"), false);
  });

  it("never overwrites confirmed customer fields with uncertain AI extraction", () => {
    const existing: ExistingLeadSnapshot = {
      id: "lead-1",
      lead_name: "Rahul Sharma",
      interest: "2 BHK Flat",
      requirements: "Confirmed east-facing flat",
      location: "Guwahati",
      budget: 4500000,
      priority: "hot",
      next_follow_up_at: "2026-12-10T10:00:00+05:30",
      notes: "Existing note",
      ai_score: 70,
    };

    const uncertainExtraction = leadCaptureExtractionSchema.parse({
      customer_name: "Different Name",
      property_or_product_interest: "Commercial Shop",
      budget_min_inr: 1000000,
      budget_max_inr: 1500000,
      budget_text: "maybe 15 lakh",
      preferred_location: "Jorhat",
      plot_or_flat_size: "500 sqft",
      purchase_timeline: "Next year",
      customer_intent: "Follow-up call",
      customer_requirements: "Shop space",
      customer_objections: ["Price concern"],
      customer_statements: ["Checking options"],
      agent_assumptions: ["Might want a shop"],
      lead_temperature: "cold",
      lead_score: 40,
      lead_score_explanation: "Uncertain follow-up.",
      recommended_next_action: "Confirm requirement on next call.",
      suggested_follow_up_date: "2026-12-20",
      spoken_language_summary: "Hindi",
      transcript: "Follow up call kiya.",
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

    const patch = computeSafeLeadMergePatch(existing, uncertainExtraction);
    assert.equal(patch.lead_name, undefined);
    assert.equal(patch.interest, undefined);
    assert.equal(patch.location, undefined);
    assert.equal(patch.budget, undefined);
    assert.equal(patch.requirements, undefined);
    assert.equal(patch.next_follow_up_at, undefined);
    assert.equal(patch.priority, undefined);

    // Placeholder name CAN be upgraded when confidence is high
    const placeholderLead: ExistingLeadSnapshot = {
      ...existing,
      lead_name: "Voice Lead (9876543210)",
      location: null,
    };
    const highConfPatch = computeSafeLeadMergePatch(placeholderLead, {
      ...uncertainExtraction,
      customer_name: "Anita Das",
      preferred_location: "Dibrugarh",
      field_confidence: {
        ...uncertainExtraction.field_confidence,
        customer_name: "high",
        location: "high",
      },
    });
    assert.equal(highConfPatch.lead_name, "Anita Das");
    assert.equal(highConfPatch.location, "Dibrugarh");

    const summary = buildLeadActivitySummary(uncertainExtraction, true);
    assert.match(summary, /AI Voice Note Update/);
    assert.match(summary, /Objections: Price concern/);
  });

  it("formats job status summaries cleanly", () => {
    const queued: LeadCaptureJobRecord = {
      id: "j1",
      userId: "u1",
      workspaceId: "w1",
      documentId: "d1",
      fileName: "voice.webm",
      mimeType: "audio/webm",
      fileSizeBytes: 1024,
      durationSeconds: 18,
      contentHash: "a".repeat(64),
      phoneNumber: "9876543210",
      normalizedMobile: "9876543210",
      status: "queued",
      retryCount: 0,
      maxAttempts: 3,
      nextRetryAt: "2026-12-04T15:00:00Z",
      errorCategory: null,
      errorMessage: null,
      leadId: null,
      leadActivityId: null,
      matchedExistingLead: false,
      transcript: null,
      extractedPayload: null,
      createdAt: "2026-12-04T15:00:00Z",
      startedAt: null,
      completedAt: null,
    };
    assert.match(formatLeadCaptureJobSummary(queued), /processing voice note/i);
  });

  it("verifies durable worker routes, maxDuration, and migration SQL invariants", () => {
    const root = process.cwd();
    const jobsRoute = fs.readFileSync(
      path.join(root, "src/app/api/leads/capture-jobs/route.ts"),
      "utf8",
    );
    const retryRoute = fs.readFileSync(
      path.join(root, "src/app/api/leads/capture-jobs/[id]/route.ts"),
      "utf8",
    );
    const workerRoute = fs.readFileSync(
      path.join(root, "src/app/api/leads/capture-jobs/worker/route.ts"),
      "utf8",
    );
    const sql = fs.readFileSync(
      path.join(root, "supabase/migrations/20261204000001_lead_capture_jobs.sql"),
      "utf8",
    );

    assert.match(jobsRoute, /export const maxDuration = 60;/);
    assert.match(retryRoute, /export const maxDuration = 60;/);
    assert.match(workerRoute, /export const maxDuration = 60;/);
    assert.match(workerRoute, /verifyCronBearerSecret/);
    assert.match(sql, /for update skip locked/i);
    assert.match(sql, /references public\.document_metadata\(id\)/i);
    assert.match(sql, /grant select on public\.lead_capture_jobs to authenticated/i);
    assert.equal(/grant .*insert.* on public\.lead_capture_jobs to authenticated/i.test(sql), false);
    assert.equal(/grant .*update.* on public\.lead_capture_jobs to authenticated/i.test(sql), false);
    assert.match(sql, /function public\.retry_failed_lead_capture_job/i);
    assert.match(sql, /function public\.complete_lead_capture_job/i);
    assert.match(sql, /pg_advisory_xact_lock/i);
  });

  it("validates SUPABASE_SERVICE_ROLE_KEY before any storage upload and does not require CRON_SECRET for after() flow", () => {
    const root = process.cwd();
    const jobsRoute = fs.readFileSync(
      path.join(root, "src/app/api/leads/capture-jobs/route.ts"),
      "utf8",
    );
    const retryRoute = fs.readFileSync(
      path.join(root, "src/app/api/leads/capture-jobs/[id]/route.ts"),
      "utf8",
    );

    const adminCheckIdx = jobsRoute.indexOf("createLeadCaptureServiceRoleClient()");
    const putIdx = jobsRoute.indexOf("putStorageObject(");
    const insertDocIdx = jobsRoute.indexOf("insertDocumentMetadataWithStorageRollback(");

    assert.ok(adminCheckIdx > 0);
    assert.ok(putIdx > adminCheckIdx, "service-role check must run before putStorageObject");
    assert.ok(
      insertDocIdx > adminCheckIdx,
      "service-role check must run before insertDocumentMetadataWithStorageRollback",
    );
    assert.match(jobsRoute, /Local server configuration is incomplete/);
    assert.equal(/CRON_SECRET/.test(jobsRoute), false);
    assert.equal(/CRON_SECRET/.test(retryRoute), false);
  });
  it("normalizes common Gemini JSON variations without inventing a transcript", () => {
    const modelOutput = normalizeLeadCaptureModelOutput({
      result: {
        customer_name: "Priya Das",
        property_or_product_interest: "Residential Plot",
        budget_min_inr: "₹20,00,000",
        budget_max_inr: "25 lakh",
        budget_text: "20–25 lakh",
        preferred_location: "Dibrugarh",
        customer_objections: "Wants clear patta documents",
        customer_statements: ["Asked for a site visit"],
        agent_assumptions: [],
        lead_temperature: "HOT",
        lead_score: "82",
        lead_score_explanation: "Clear budget and immediate interest.",
        recommended_next_action: "Share matching plots and arrange a visit.",
        suggested_follow_up_date: null,
        transcription: "Priya Das wants a residential plot in Dibrugarh.",
        field_confidence: {
          customer_name: "High confidence",
          interest: "medium",
          budget: "high",
          location: "High",
          size: "uncertain",
          timeline: "low",
          overall: "high",
        },
      },
    });

    const parsed = leadCaptureExtractionSchema.safeParse(modelOutput);
    assert.equal(parsed.success, true);
    if (!parsed.success) return;
    assert.equal(parsed.data.budget_min_inr, 2_000_000);
    assert.equal(parsed.data.budget_max_inr, 2_500_000);
    assert.equal(parsed.data.lead_score, 82);
    assert.equal(parsed.data.lead_temperature, "hot");
    assert.deepEqual(parsed.data.customer_objections, ["Wants clear patta documents"]);
    assert.equal(parsed.data.field_confidence.customer_name, "high");
    assert.equal(parsed.data.field_confidence.size, "low");
    assert.equal(parsed.data.transcript, "Priya Das wants a residential plot in Dibrugarh.");
    assert.deepEqual(parsed.data.preferred_locations, []);
  });

  it("rejects a missing transcript instead of creating a fabricated lead", () => {
    const parsed = leadCaptureExtractionSchema.safeParse(
      normalizeLeadCaptureModelOutput({
        customer_name: "Unknown",
        lead_score: "not a number",
        lead_temperature: "unknown",
      }),
    );
    assert.equal(parsed.success, false);
  });

});

