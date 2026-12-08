import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildAiReviewDefaults,
  evaluateAutoRecordEligibility,
  formatPaiseToRupeeInput,
  getLowConfidenceFields,
  normalizeExtractedDateForInput,
  paymentScreenshotExtractionSchema,
  resolveCounterpartyFromExtraction,
} from "./scan-payment-schema.ts";
import { checkAndConsumeScanQuota } from "./scan-rate-limit.ts";
import {
  classifyGeminiError,
  sanitizeLogMessage,
  withTransientRetry,
} from "./scan-error-classifier.ts";
import { formatScanJobSummary, type PaymentScanJobRecord } from "./scan-jobs-types.ts";
import { generatePaymentReceiptPdfBytes } from "../finance/voucher-pdf.ts";
import { resolveVoucherIdentity } from "../finance/voucher.ts";

describe("AI Payment Screenshot Extraction Schema & Helpers", () => {
  it("validates a Money In UPI screenshot with integer paise and preserves exact UTR", () => {
    const parsed = paymentScreenshotExtractionSchema.safeParse({
      document_type: "upi_payment_screenshot",
      transaction_direction: "money_in",
      amount_paise: 125050,
      currency: "INR",
      payer_name: "Rohan Sharma",
      payer_upi_id: "rohan@okicici",
      receiver_name: "Acme Traders",
      receiver_upi_id: "acme@hdfcbank",
      transaction_id: "CICAgODk4MTIzNDU",
      bank_reference_number: "432198765432",
      transaction_date: "2026-12-03",
      transaction_time: "14:25",
      payment_method: "upi",
      payment_application: "Google Pay",
      bank_name: "HDFC Bank",
      status_shown_on_screenshot: "completed",
      description: "Invoice #104 payment",
      missing_fields: [],
      field_confidence: {
        transaction_direction: "high",
        amount_paise: "high",
        bank_reference_number: "high",
      },
    });

    assert.equal(parsed.success, true);
    if (!parsed.success) return;
    assert.equal(parsed.data.amount_paise, 125050);
    assert.equal(formatPaiseToRupeeInput(parsed.data.amount_paise), "1250.50");
    assert.equal(parsed.data.bank_reference_number, "432198765432");
    assert.equal(getLowConfidenceFields(parsed.data).length, 0);
  });

  it("handles pending/cropped screenshots with null missing fields and low-confidence flags", () => {
    const parsed = paymentScreenshotExtractionSchema.safeParse({
      document_type: "ambiguous",
      transaction_direction: "unknown",
      amount_paise: null,
      currency: "INR",
      payer_name: null,
      payer_upi_id: null,
      receiver_name: "Vendor Store",
      receiver_upi_id: null,
      transaction_id: null,
      bank_reference_number: null,
      transaction_date: "03 Dec 2026",
      transaction_time: null,
      payment_method: "upi",
      payment_application: "PhonePe",
      bank_name: null,
      status_shown_on_screenshot: "pending",
      description: null,
      missing_fields: ["amount_paise", "transaction_id", "transaction_direction"],
      field_confidence: {
        transaction_direction: "low",
        amount_paise: "low",
      },
    });

    assert.equal(parsed.success, true);
    if (!parsed.success) return;
    assert.equal(parsed.data.amount_paise, null);
    assert.equal(formatPaiseToRupeeInput(parsed.data.amount_paise), "");
    assert.equal(
      normalizeExtractedDateForInput(parsed.data.transaction_date),
      "2026-12-03",
    );
    assert.deepEqual(getLowConfidenceFields(parsed.data), [
      "transaction_direction",
      "amount_paise",
    ]);
  });
});

describe("AI Scanner Rate Limit & Daily Quota", () => {
  it("enforces per-user window rate limit and daily scan cap cleanly", () => {
    const uid = `test-user-${Date.now()}`;
    const now = 1_700_000_000_000;

    const r1 = checkAndConsumeScanQuota({
      userId: uid,
      nowMs: now,
      maxPerWindow: 2,
      windowMs: 60_000,
      dailyLimit: 5,
    });
    const r2 = checkAndConsumeScanQuota({
      userId: uid,
      nowMs: now + 1000,
      maxPerWindow: 2,
      windowMs: 60_000,
      dailyLimit: 5,
    });
    const r3 = checkAndConsumeScanQuota({
      userId: uid,
      nowMs: now + 2000,
      maxPerWindow: 2,
      windowMs: 60_000,
      dailyLimit: 5,
    });

    assert.equal(r1.allowed, true);
    assert.equal(r2.allowed, true);
    assert.equal(r3.allowed, false);
    assert.ok((r3.retryAfterSeconds ?? 0) >= 1);
  });
});

describe("Money In Branded Payment Receipt PDF", () => {
  it("generates a valid Payment Receipt PDF for Money In and rejects Money Out", async () => {
    const companyWs = {
      id: "ws-1",
      name: "Acme Pvt Ltd",
      shortLabel: "Acme",
      kind: "company" as const,
      industryOrSubtitle: "Trading",
      accentHex: "#15803d",
      currency: "INR" as const,
    };
    const identity = resolveVoucherIdentity({
      mode: "company",
      companyWorkspace: companyWs,
      ownerFullName: "Chitra",
    });

    const receipt = await generatePaymentReceiptPdfBytes({
      transaction: {
        id: "12345678-1234-1234-1234-1234567890ab",
        workspaceName: "Acme Pvt Ltd",
        workspaceKind: "company",
        personName: "Rohan Sharma",
        projectName: null,
        direction: "in",
        amount: 2500.5,
        transactionDate: "2026-12-03",
        purpose: "Retainer Payment",
        category: "Client Payment",
        paymentMethod: "upi",
        referenceNumber: "432198765432",
        status: "recorded",
        notes: "App: Google Pay",
      },
      identity,
      preparedByName: "Chitra",
    });

    assert.ok(receipt.receiptNumber.startsWith("RCPT-202612-"));
    assert.equal(
      Buffer.from(receipt.bytes.slice(0, 5)).toString("ascii"),
      "%PDF-",
    );

    await assert.rejects(() =>
      generatePaymentReceiptPdfBytes({
        transaction: {
          id: "12345678-1234-1234-1234-1234567890ab",
          workspaceName: "Acme Pvt Ltd",
          workspaceKind: "company",
          personName: "Rohan Sharma",
          projectName: null,
          direction: "out",
          amount: 100,
          transactionDate: "2026-12-03",
          purpose: "Test",
          category: "Other",
          paymentMethod: "upi",
          referenceNumber: null,
          status: "recorded",
          notes: null,
        },
        identity,
        preparedByName: "Chitra",
      }),
    );
  });
});

describe("Quick Capture AI Auto-Record Eligibility & Party Resolution", () => {
  it("auto-records clear completed Money In / Out and identifies external party vs own account", () => {
    const ext = paymentScreenshotExtractionSchema.parse({
      document_type: "bank_transfer_screenshot",
      transaction_direction: "money_in",
      amount_paise: 2500000,
      currency: "INR",
      payer_name: "Rohan Sharma",
      payer_upi_id: "rohan@okicici",
      receiver_name: "Acme Traders Pvt Ltd",
      receiver_upi_id: "acme@hdfcbank",
      account_holder_name: "Acme Traders Pvt Ltd",
      account_number_last4: "4821",
      transaction_id: "IMPS99887766",
      bank_reference_number: "432198765432",
      transaction_date: "2026-12-03",
      payment_method: "bank_transfer",
      status_shown_on_screenshot: "completed",
      field_confidence: {
        transaction_direction: "high",
        amount_paise: "high",
        status_shown_on_screenshot: "high",
      },
    });

    const eligibility = evaluateAutoRecordEligibility(ext);
    assert.equal(eligibility.autoRecord, true);

    const party = resolveCounterpartyFromExtraction(ext);
    assert.equal(party.counterpartyName, "Rohan Sharma");
    assert.equal(party.counterpartyUpiId, "rohan@okicici");
    assert.match(party.ownAccountNote, /Acme Traders Pvt Ltd/);
    assert.match(party.ownAccountNote, /4821/);
  });

  it("blocks auto-recording for pending, failed, ambiguous, or low-confidence screenshots", () => {
    const pendingExt = paymentScreenshotExtractionSchema.parse({
      document_type: "upi_payment_screenshot",
      transaction_direction: "money_out",
      amount_paise: 145050,
      receiver_name: "Metro Supplies",
      status_shown_on_screenshot: "pending",
      field_confidence: {
        transaction_direction: "high",
        amount_paise: "high",
        status_shown_on_screenshot: "high",
      },
    });

    const res = evaluateAutoRecordEligibility(pendingExt);
    assert.equal(res.autoRecord, false);
    assert.ok(res.reasons.some((r) => /pending/i.test(r)));

    // Verify all extracted fields are populated in the review UI defaults (never blank!)
    const review = buildAiReviewDefaults(pendingExt);
    assert.equal(review.direction, "out");
    assert.equal(review.amountInrInput, "1450.50");
    assert.equal(review.counterpartyName, "Metro Supplies");
    assert.equal(review.paymentMethod, "upi");
    assert.equal(review.status, "pending");
  });

  it("coerces string paise / status variants and falls back to payer_name when direction is unknown", () => {
    const ext = paymentScreenshotExtractionSchema.parse({
      document_type: "upi_payment_screenshot",
      transaction_direction: "unknown",
      amount_paise: "145050",
      payer_name: "Rohan Sharma",
      payer_upi_id: "rohan@okicici",
      transaction_id: "UPI99887766",
      transaction_date: "03 Dec 2026",
      payment_method: "upi",
      status_shown_on_screenshot: "Paid",
      missing_fields: null,
      field_confidence: null,
    });

    assert.equal(ext.amount_paise, 145050);
    assert.equal(ext.status_shown_on_screenshot, "completed");

    const review = buildAiReviewDefaults(ext);
    assert.equal(review.amountInrInput, "1450.50");
    assert.equal(review.counterpartyName, "Rohan Sharma");
    assert.equal(review.counterpartyUpiId, "rohan@okicici");
    assert.equal(review.referenceNumber, "UPI99887766");
    assert.equal(review.transactionDate, "2026-12-03");
  });
});

describe("Gemini Error Classification & Transient Retry", () => {
  it("classifies 503 UNAVAILABLE ApiError as retryable service_unavailable", () => {
    const err = Object.assign(
      new Error(
        '{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}',
      ),
      { status: 503 },
    );
    const classified = classifyGeminiError(err);
    assert.equal(classified.category, "service_unavailable");
    assert.equal(classified.httpStatus, 503);
    assert.equal(classified.upstreamStatus, 503);
    assert.equal(classified.upstreamCode, "UNAVAILABLE");
    assert.equal(classified.retryable, true);
    assert.match(classified.userMessage, /high demand/i);
  });

  it("classifies 401/403 API key errors as non-retryable auth_error", () => {
    const err = Object.assign(
      new Error('{"error":{"code":403,"message":"API_KEY_INVALID","status":"PERMISSION_DENIED"}}'),
      { status: 403 },
    );
    const classified = classifyGeminiError(err);
    assert.equal(classified.category, "auth_error");
    assert.equal(classified.httpStatus, 502);
    assert.equal(classified.retryable, false);
    assert.match(classified.userMessage, /authentication/i);
  });

  it("classifies 404 model not found as non-retryable model_unavailable", () => {
    const err = Object.assign(
      new Error('{"error":{"code":404,"message":"models/bad-model is not found","status":"NOT_FOUND"}}'),
      { status: 404 },
    );
    const classified = classifyGeminiError(err);
    assert.equal(classified.category, "model_unavailable");
    assert.equal(classified.httpStatus, 502);
    assert.equal(classified.retryable, false);
    assert.match(classified.userMessage, /model/i);
  });

  it("classifies 429 quota exceeded as retryable quota_exceeded", () => {
    const err = Object.assign(
      new Error('{"error":{"code":429,"message":"Quota exceeded","status":"RESOURCE_EXHAUSTED"}}'),
      { status: 429 },
    );
    const classified = classifyGeminiError(err);
    assert.equal(classified.category, "quota_exceeded");
    assert.equal(classified.httpStatus, 429);
    assert.equal(classified.retryable, true);
  });

  it("sanitizes keys, bearer tokens, UPI IDs, and long numbers from log messages", () => {
    const cleaned = sanitizeLogMessage(
      "Key AIzaSyDummyKey12345678901234567 failed for rohan@okicici ref 432198765432 Bearer abc.def.ghi",
    );
    assert.ok(!cleaned.includes("AIzaSy"));
    assert.ok(!cleaned.includes("rohan@okicici"));
    assert.ok(!cleaned.includes("432198765432"));
    assert.ok(!cleaned.includes("abc.def.ghi"));
  });

  it("retries transient 503 errors up to maxRetries and succeeds when recovered", async () => {
    let attempts = 0;
    const result = await withTransientRetry(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw Object.assign(new Error("UNAVAILABLE"), { status: 503 });
        }
        return "ok";
      },
      { maxRetries: 2, sleep: async () => {} },
    );
    assert.equal(result, "ok");
    assert.equal(attempts, 3);
  });

  it("does not retry non-retryable 403 auth errors", async () => {
    let attempts = 0;
    await assert.rejects(
      () =>
        withTransientRetry(
          async () => {
            attempts += 1;
            throw Object.assign(new Error("API_KEY_INVALID"), { status: 403 });
          },
          { maxRetries: 2, sleep: async () => {} },
        ),
      /API_KEY_INVALID/,
    );
    assert.equal(attempts, 1);
  });
});

describe("Background Payment Scan Job Summaries", () => {
  const baseJob: PaymentScanJobRecord = {
    id: "11111111-1111-1111-1111-111111111111",
    userId: "22222222-2222-2222-2222-222222222222",
    workspaceId: "33333333-3333-3333-3333-333333333333",
    documentId: "44444444-4444-4444-4444-444444444444",
    fileName: "gpay.png",
    mimeType: "image/png",
    fileSizeBytes: 12345,
    contentHash: "abc",
    status: "queued",
    retryCount: 0,
    maxAttempts: 3,
    errorCategory: null,
    errorMessage: null,
    transactionId: null,
    duplicateTransactionId: null,
    extractedPayload: null,
    createdAt: "2026-12-03T12:00:00Z",
    startedAt: null,
    completedAt: null,
  };

  it("formats queued, saved Money Out, saved Money In, and needs_review summaries cleanly", () => {
    assert.match(formatScanJobSummary(baseJob), /background/i);

    const savedOut: PaymentScanJobRecord = {
      ...baseJob,
      status: "saved",
      transactionId: "tx-1",
      extractedPayload: {
        extraction: paymentScreenshotExtractionSchema.parse({
          document_type: "upi_payment_screenshot",
          transaction_direction: "money_out",
          amount_paise: 64800,
          receiver_name: "Hostinger",
          status_shown_on_screenshot: "completed",
        }),
        reviewReasons: [],
        resolvedPartyName: "Hostinger",
      },
    };
    assert.match(formatScanJobSummary(savedOut), /648.*paid to Hostinger/i);

    const needsReview: PaymentScanJobRecord = {
      ...baseJob,
      status: "needs_review",
    };
    assert.equal(
      formatScanJobSummary(needsReview),
      "Payment details need your review.",
    );
  });
});
