import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import type { LeadRecord } from "../../types/workspace.ts";
import {
  buildLeadPlaceholderName,
  computeSafeLeadMergePatch,
  leadCaptureExtractionSchema,
  normalizeRealEstateExtraction,
  type ExistingLeadSnapshot,
} from "./lead-capture-schema.ts";
import {
  computeNextActionRecommendation,
  extractPreferredLocationsList,
  extractStructuredCallNotes,
  extractVisitAndFollowUpSchedule,
  formatLeadBudgetDisplay,
  resolveKnownAudioDuration,
  sanitizeLandTypeDisplay,
} from "./lead-detail-helpers.ts";
import {
  extractCanonicalLegalTerms,
  extractCanonicalLocations,
  normalizeSingleLocationAlias,
} from "./real-estate-vocabulary.ts";

describe("Custom Upper Assam Real Estate Vocabulary & Lead Details", () => {
  it("1. normalizes Bongal Gaon even when transcribed as Bongaigaon/Bangal Gaon/Bongalgaon", () => {
    assert.equal(normalizeSingleLocationAlias("Bongaigaon").canonical, "Bongal Gaon");
    assert.equal(normalizeSingleLocationAlias("Bangal Gaon").canonical, "Bongal Gaon");
    assert.equal(normalizeSingleLocationAlias("Bongalgaon").canonical, "Bongal Gaon");

    const res = extractCanonicalLocations({
      rawLocations: ["Bongaigaon"],
      transcript: "Customer wants plot in Bongaigaon area.",
    });
    assert.deepEqual(res.locations, ["Bongal Gaon"]);
  });

  it("2. recognizes Khanikar (Khonikar/Khanikaar) and Hatimora accurately without misclassifying landmarks", () => {
    const res = extractCanonicalLocations({
      rawLocations: ["Khonikar", "Hatimora"],
      transcript: "Khonikar aur Hatimora mein land chahiye near Khanikar Stadium.",
    });
    assert.ok(res.locations.includes("Khanikar"));
    assert.ok(res.locations.includes("Hatimora"));
    assert.ok(res.landmarks.includes("Khanikar Stadium"));

    // Landmark-only mention should not automatically add a residential locality
    const landmarkOnly = extractCanonicalLocations({
      rawLocations: ["Tinsukia Court"],
      transcript: "Near Tinsukia Court.",
    });
    assert.deepEqual(landmarkOnly.locations, []);
    assert.deepEqual(landmarkOnly.landmarks, ["Tinsukia Court"]);
  });

  it("3. recognizes Miyadi Patta (including Myadi Patta) and approved legal terms", () => {
    const legal = extractCanonicalLegalTerms({
      rawLandType: "Myadi Patta",
      transcript: "Customer ko Myadi Patta aur Clear Documents chahiye.",
    });
    assert.equal(legal.landType, "Miyadi Patta");
    assert.ok(legal.legalTerms.includes("Miyadi Patta"));
    assert.ok(legal.legalTerms.includes("Clear Documents"));
  });

  it("4 & 10. extracts multiple locations from one recording while preserving original transcript verbatim", () => {
    const originalTranscript =
      "I want land in Bongaigaon, Khonikar, Hatimora, Mancotta or Lahowal. My budget is around 20 lakhs. I will come to the office on 25 December.";

    const raw = leadCaptureExtractionSchema.parse({
      customer_name: null,
      property_or_product_interest: "Land",
      budget_min_inr: 2000000,
      budget_max_inr: 2000000,
      budget_text: "around 20 lakhs",
      preferred_location: "Bongaigaon, Khonikar",
      preferred_locations: ["Bongaigaon", "Khonikar", "Hatimora", "Mancotta", "Lahowal"],
      plot_or_flat_size: null,
      purchase_timeline: null,
      customer_intent: "Buy residential land",
      customer_requirements: "Looking for land around 20 lakh in 5 localities",
      customer_objections: [],
      customer_statements: ["Budget around 20 lakhs"],
      agent_assumptions: [],
      lead_temperature: "warm",
      lead_score: 75,
      lead_score_explanation: "Clear budget, 5 localities, and office visit date.",
      recommended_next_action: "Prepare options before 25 December office visit.",
      suggested_follow_up_date: "2026-12-20",
      office_visit_date: "2026-12-25",
      structured_notes: [
        "Looking for land around ₹20 lakh.",
        "Interested in five specified localities.",
      ],
      spoken_language_summary: "English",
      transcript: originalTranscript,
      field_confidence: {
        customer_name: "low",
        interest: "high",
        budget: "high",
        location: "high",
        size: "low",
        timeline: "medium",
        overall: "high",
      },
    });

    const normalized = normalizeRealEstateExtraction(raw);
    assert.deepEqual(normalized.preferred_locations, [
      "Bongal Gaon",
      "Khanikar",
      "Hatimora",
      "Mancotta",
      "Lahowal",
    ]);
    // Original transcript MUST remain untouched!
    assert.equal(normalized.transcript, originalTranscript);
  });

  it("5 & 6. displays multiple locations separately and keeps Office Visit and Next Follow-up separate", () => {
    const lead: LeadRecord = {
      id: "lead-1",
      workspaceId: "ws-1",
      workspaceName: "Tora Developers",
      linkedPersonId: null,
      leadName: "Kamal",
      mobile: "+91 97077 70290",
      email: null,
      source: "phone",
      interest: "Land",
      requirements: null,
      location: "Bongal Gaon, Khanikar, Hatimora, Mancotta, Lahowal",
      budget: 2000000,
      expectedValue: null,
      priority: "warm",
      stage: "new",
      nextFollowUpAt: "2026-12-20T10:00:00+05:30",
      notes: null,
      aiScore: 75,
      aiInsights: {
        preferred_locations: [
          "Bongal Gaon",
          "Khanikar",
          "Hatimora",
          "Mancotta",
          "Lahowal",
        ],
        office_visit_date: "2026-12-25",
        office_visit_time: null,
        suggested_follow_up_date: "2026-12-20",
        follow_up_time: null,
        structured_notes: [
          "Looking for land around ₹20 lakh.",
          "Prefers Miyadi Patta land.",
        ],
      },
      convertedAt: null,
      createdAt: "2026-12-04T16:00:00Z",
    };

    const locs = extractPreferredLocationsList(lead);
    assert.equal(locs.length, 5);
    assert.deepEqual(locs, [
      "Bongal Gaon",
      "Khanikar",
      "Hatimora",
      "Mancotta",
      "Lahowal",
    ]);

    const { primaryCards } = extractVisitAndFollowUpSchedule(lead);
    assert.equal(primaryCards.length, 3);
    const office = primaryCards.find((c) => c.key === "office_visit")!;
    const site = primaryCards.find((c) => c.key === "site_visit")!;
    const followUp = primaryCards.find((c) => c.key === "next_follow_up")!;
    assert.equal(office.label, "Office Visit");
    assert.match(office.dateLabel ?? "", /25 Dec 2026/);
    assert.equal(office.timeLabel, null);
    assert.equal(office.status, "Planned");
    assert.equal(site.status, "Not Scheduled");
    assert.equal(followUp.label, "Next Follow-up");
    assert.match(followUp.dateLabel ?? "", /20 Dec 2026/);

    const next = computeNextActionRecommendation(lead);
    assert.match(next.headline, /25 Dec 2026/);
    assert.equal(next.isSuggestedOnly, false);

    // Older manual lead without aiInsights or voiceCaptures
    const manualLead: LeadRecord = {
      ...lead,
      budget: null,
      location: null,
      nextFollowUpAt: null,
      aiScore: null,
      aiInsights: null,
      voiceCaptures: [],
    };
    const emptySched = extractVisitAndFollowUpSchedule(manualLead);
    assert.ok(emptySched.primaryCards.every((c) => c.status === "Not Scheduled"));
    assert.equal(computeNextActionRecommendation(manualLead).isSuggestedOnly, true);

    // Audio duration fallback fixes 0:00 / 0:00 on WebM without container duration
    assert.equal(resolveKnownAudioDuration(Infinity, 18.4, 18), 18.4);
    assert.equal(resolveKnownAudioDuration(0, null, 24), 24);
    assert.equal(resolveKnownAudioDuration(12.5, 18, 24), 12.5);

    const notes = extractStructuredCallNotes(lead);
    assert.equal(notes.length, 2);
  });

  it("7 & 8. handles missing names safely and matches Hindi, Assamese, and Hinglish vocabulary", () => {
    assert.equal(buildLeadPlaceholderName("+91 9876543210"), "+91 9876543210");
    assert.equal(
      /voice lead|ai lead|audio lead/i.test(buildLeadPlaceholderName("+91 9876543210")),
      false,
    );

    const hinglish = extractCanonicalLocations({
      transcript: "Borborua aru Milanagar-ot Myadi Patta mati lage, Chabua Main Town-o hobo.",
    });
    assert.ok(hinglish.locations.includes("Borboruah"));
    assert.ok(hinglish.locations.includes("Milan Nagar"));
    assert.ok(hinglish.locations.includes("Chabua"));
  });

  it("9. never overwrites confirmed customer data with low-confidence extraction", () => {
    const existing: ExistingLeadSnapshot = {
      id: "l-1",
      lead_name: "Kamal",
      interest: "Land",
      requirements: "Confirmed 2 Katha in Khanikar",
      location: "Khanikar",
      budget: 2000000,
      priority: "hot",
      next_follow_up_at: "2026-12-20T10:00:00+05:30",
      notes: "Confirmed",
      ai_score: 80,
    };
    const lowConf = leadCaptureExtractionSchema.parse({
      customer_name: "Other",
      property_or_product_interest: "Flat",
      budget_min_inr: null,
      budget_max_inr: 500000,
      budget_text: "5 lakh",
      preferred_location: "Chabua",
      preferred_locations: ["Chabua"],
      plot_or_flat_size: null,
      purchase_timeline: null,
      customer_intent: "Call",
      customer_requirements: null,
      customer_objections: [],
      customer_statements: [],
      agent_assumptions: [],
      lead_temperature: "cold",
      lead_score: 30,
      lead_score_explanation: "Uncertain",
      recommended_next_action: "Call back",
      suggested_follow_up_date: null,
      spoken_language_summary: "Hinglish",
      transcript: "Unclear call.",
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
    const patch = computeSafeLeadMergePatch(existing, lowConf);
    assert.equal(patch.lead_name, undefined);
    assert.equal(patch.location, undefined);
    assert.equal(patch.budget, undefined);
    assert.equal(patch.priority, undefined);
  });

  it("11, 12 & 13. verifies private audio playback, Quick Capture history removal, and unified Lead UI", () => {
    const root = process.cwd();
    const quickLead = fs.readFileSync(
      path.join(root, "src/components/quick-capture/quick-capture-ai-lead.tsx"),
      "utf8",
    );
    const detailView = fs.readFileSync(
      path.join(root, "src/components/leads/lead-detail-view.tsx"),
      "utf8",
    );
    const leadsManager = fs.readFileSync(
      path.join(root, "src/components/leads/leads-manager.tsx"),
      "utf8",
    );

    const playerSrc = fs.readFileSync(
      path.join(root, "src/components/leads/lead-voice-audio-player.tsx"),
      "utf8",
    );

    // 12. Quick Capture no longer displays Recent Voice Captures
    assert.equal(/Recent Voice Captures/i.test(quickLead), false);
    assert.equal(/recentJobs/.test(quickLead), false);

    // 11. Private audio playback preserved in Lead Details via LeadVoiceAudioPlayer
    assert.match(detailView, /<LeadVoiceAudioPlayer/);
    assert.match(playerSrc, /\/api\/documents\/\$\{encodeURIComponent\(documentId\)\}\/content/);
    assert.match(detailView, /Customer Requirements/);
    assert.match(detailView, /AI Lead Intelligence/);
    assert.match(detailView, /Activity &amp; Updates/);

    // Independent desktop scrolling + mobile full-page scroll
    assert.match(detailView, /lg:h-\[calc\(100dvh-7\.5rem\)\]/);
    assert.match(detailView, /lg:overflow-y-auto/);

    // 13. Manual and voice-created leads share the same LeadsManager listing
    assert.equal(/Audio Lead|Voice Lead/i.test(leadsManager), false);
  });

  it("14. enforces location consistency with 'and', separates Property Type from Land Type, formats budget ranges, and decouples Office Visit from Follow-up", () => {
    const locRes = extractCanonicalLocations({
      rawLocationString: "Khanikar, Borgaw and Thokorthan",
    });
    assert.deepEqual(locRes.locations, ["Khanikar", "Borgaw", "Thokorthan"]);

    // Property Type must never leak into Land Type & Legal
    const legal = extractCanonicalLegalTerms({
      rawLandType: "Residential Plot",
      transcript: "Customer wants a residential plot in Khanikar.",
    });
    assert.equal(legal.landType, null);

    // Office visit date alone should NOT populate suggested_follow_up_date
    const normalizedVisitOnly = normalizeRealEstateExtraction(
      leadCaptureExtractionSchema.parse({
        customer_name: "Kamal",
        property_or_product_interest: "Residential Plot",
        budget_min_inr: 1500000,
        budget_max_inr: 2000000,
        budget_text: "15 to 20 lakhs",
        preferred_location: "Khanikar, Borgaw and Thokorthan",
        preferred_locations: ["Khanikar", "Borgaw", "Thokorthan"],
        land_type: "Residential Plot",
        plot_or_flat_size: null,
        purchase_timeline: null,
        customer_intent: "Buy plot",
        customer_requirements: null,
        customer_objections: [],
        customer_statements: [],
        agent_assumptions: [],
        lead_temperature: "warm",
        lead_score: 70,
        lead_score_explanation: "Clear budget range and locations.",
        recommended_next_action: "Prepare options for 5 Dec office visit.",
        office_visit_date: "2026-12-05",
        suggested_follow_up_date: "2026-12-05",
        spoken_language_summary: "Hinglish",
        transcript: "Khanikar, Borgaw and Thokorthan. 15 to 20 lakhs. Tomorrow office coming.",
        field_confidence: {
          customer_name: "high",
          interest: "high",
          budget: "high",
          location: "high",
          size: "low",
          timeline: "medium",
          overall: "high",
        },
      }),
    );
    assert.equal(normalizedVisitOnly.land_type, null);
    assert.equal(normalizedVisitOnly.suggested_follow_up_date, null);
    assert.deepEqual(normalizedVisitOnly.preferred_locations, [
      "Khanikar",
      "Borgaw",
      "Thokorthan",
    ]);

    const leadObj: LeadRecord = {
      id: "l-range",
      workspaceId: "ws-1",
      workspaceName: "Tora Developers",
      linkedPersonId: null,
      leadName: "Kamal",
      mobile: "9876543210",
      email: null,
      source: "phone",
      interest: "Residential Plot",
      requirements: null,
      location: "Khanikar, Borgaw, Thokorthan",
      budget: 2000000,
      expectedValue: null,
      priority: "warm",
      stage: "new",
      nextFollowUpAt: "2026-12-05T10:00:00+05:30",
      notes: null,
      aiScore: 70,
      aiInsights: {
        ...normalizedVisitOnly,
        land_type: "Residential Plot", // simulate older stored row
      },
      convertedAt: null,
      createdAt: "2026-12-04T16:00:00Z",
    };

    assert.equal(sanitizeLandTypeDisplay(leadObj), null);
    assert.equal(formatLeadBudgetDisplay(leadObj), "₹15–20 Lakhs");
    const sched = extractVisitAndFollowUpSchedule(leadObj).primaryCards;
    assert.equal(sched.find((c) => c.key === "office_visit")?.status, "Planned");
    assert.equal(sched.find((c) => c.key === "next_follow_up")?.status, "Not Scheduled");

    const notes = extractStructuredCallNotes(leadObj);
    assert.ok(notes.some((n) => n.includes("Khanikar, Borgaw, Thokorthan")));
  });

  it("15. excludes hallucinated Bongal Gaon when transcript only mentions Khanikar, Borgaw, Thokorthan and strips Customer Name from notes", () => {
    const samiranLead: LeadRecord = {
      id: "l-samiran",
      workspaceId: "ws-1",
      workspaceName: "Tora Developers",
      linkedPersonId: null,
      leadName: "Samiran",
      mobile: "9876543210",
      email: null,
      source: "phone",
      interest: "Land",
      requirements: null,
      location: "Khanikar, Bongal Gaon, Borgaw, Thokorthan",
      budget: 2000000,
      expectedValue: null,
      priority: "warm",
      stage: "new",
      nextFollowUpAt: null,
      notes: null,
      aiScore: 72,
      aiInsights: {
        preferred_locations: [
          "Khanikar",
          "Bongal Gaon",
          "Borgaw",
          "Thokorthan",
        ],
        structured_notes: [
          "Customer Name: Samiran",
          "Locations: Khanikar, Borgaw, Thokorthan",
          "Budget: 15 to 20 Lakhs",
        ],
        transcript:
          "Samiran. Customer name Samiran. Land searching for Khanikar, Borgaw, Thokorthan. Budget 15 to 20 lakhs. Office visit tomorrow.",
      },
      convertedAt: null,
      createdAt: "2026-12-04T16:00:00Z",
    };

    assert.deepEqual(extractPreferredLocationsList(samiranLead), [
      "Khanikar",
      "Borgaw",
      "Thokorthan",
    ]);

    const notes = extractStructuredCallNotes(samiranLead);
    assert.equal(notes.some((n) => /Customer Name/i.test(n)), false);
    assert.ok(notes.some((n) => n.includes("Khanikar, Borgaw, Thokorthan")));

    // When Bongaigaon IS in transcript, Bongal Gaon is kept
    const deepLead: LeadRecord = {
      ...samiranLead,
      location: "Bongaigaon",
      aiInsights: {
        preferred_locations: ["Bongal Gaon"],
        transcript: "Customer name Deep Joshi. Land searching for Bongaigaon.",
      },
    };
    assert.deepEqual(extractPreferredLocationsList(deepLead), ["Bongal Gaon"]);

    // Manually confirmed locations are always preserved
    const confirmedLead: LeadRecord = {
      ...samiranLead,
      aiInsights: {
        ...samiranLead.aiInsights,
        confirmed_by_user: true,
      },
    };
    assert.deepEqual(extractPreferredLocationsList(confirmedLead), [
      "Khanikar",
      "Bongal Gaon",
      "Borgaw",
      "Thokorthan",
    ]);
  });
});

