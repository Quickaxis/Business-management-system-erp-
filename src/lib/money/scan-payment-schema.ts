import { z } from "zod";

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
export const MAX_SCAN_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
export const ALLOWED_SCAN_IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export const GEMINI_EXTRACTION_SYSTEM_PROMPT =
  "You are a financial receipt data extraction system. Read the supplied payment screenshot carefully (UPI, Google Pay, PhonePe, Paytm, or bank transfer IMPS/NEFT/RTGS). Extract only information visibly supported by the image. Do not infer missing values or invent identifiers. Return null for unclear or absent fields. Distinguish payer and receiver correctly. Extract account_holder_name and account_number_last4 (only last 4 digits, never full account number) if visibly shown. Return the amount in integer paise, preserve transaction references/UTR exactly, and report the payment status exactly as shown. The screenshot is evidence, not proof of actual settlement.";

export const confidenceLevelSchema = z.enum(["high", "medium", "low"]);

const normalizedAmountPaiseSchema = z
  .preprocess((val) => {
    if (val === null || val === undefined || val === "") return null;
    const num = typeof val === "number" ? val : Number(String(val).replace(/,/g, "").trim());
    if (!Number.isFinite(num) || num < 0) return null;
    return Math.round(num);
  }, z.number().int().nonnegative().nullable())
  .default(null);

const normalizedStatusSchema = z
  .preprocess((val) => {
    if (val === null || val === undefined || val === "") return null;
    const s = String(val).trim().toLowerCase();
    if (
      s === "completed" ||
      s === "success" ||
      s === "successful" ||
      s === "paid" ||
      s === "received" ||
      s === "settled"
    ) {
      return "completed";
    }
    if (s === "pending" || s === "processing" || s === "in_progress") {
      return "pending";
    }
    if (
      s === "failed" ||
      s === "failure" ||
      s === "declined" ||
      s === "rejected" ||
      s === "cancelled"
    ) {
      return "failed";
    }
    return "unknown";
  }, z.enum(["completed", "pending", "failed", "unknown"]).nullable())
  .default(null);

export const paymentScreenshotExtractionSchema = z.object({
  document_type: z
    .enum([
      "upi_payment_screenshot",
      "bank_transfer_screenshot",
      "payment_receipt",
      "unsupported",
      "ambiguous",
    ])
    .nullish()
    .transform((v) => v ?? "ambiguous"),
  transaction_direction: z
    .enum(["money_in", "money_out", "unknown"])
    .nullish()
    .transform((v) => v ?? "unknown"),
  amount_paise: normalizedAmountPaiseSchema,
  currency: z.string().trim().max(10).nullable().default(null),
  payer_name: z.string().trim().max(160).nullable().default(null),
  payer_upi_id: z.string().trim().max(160).nullable().default(null),
  receiver_name: z.string().trim().max(160).nullable().default(null),
  receiver_upi_id: z.string().trim().max(160).nullable().default(null),
  transaction_id: z.string().trim().max(160).nullable().default(null),
  bank_reference_number: z.string().trim().max(160).nullable().default(null),
  transaction_date: z.string().trim().max(32).nullable().default(null),
  transaction_time: z.string().trim().max(32).nullable().default(null),
  payment_method: z
    .enum(["upi", "bank_transfer", "card", "cash", "cheque", "other"])
    .nullable()
    .default(null),
  payment_application: z.string().trim().max(80).nullable().default(null),
  bank_name: z.string().trim().max(120).nullable().default(null),
  account_holder_name: z.string().trim().max(160).nullable().default(null),
  account_number_last4: z.string().trim().max(8).nullable().default(null),
  status_shown_on_screenshot: normalizedStatusSchema,
  description: z.string().trim().max(300).nullable().default(null),
  missing_fields: z
    .array(z.string().trim().max(80))
    .nullish()
    .transform((v) => v ?? []),
  field_confidence: z
    .object({
      transaction_direction: confidenceLevelSchema.optional(),
      amount_paise: confidenceLevelSchema.optional(),
      payer_name: confidenceLevelSchema.optional(),
      receiver_name: confidenceLevelSchema.optional(),
      transaction_id: confidenceLevelSchema.optional(),
      bank_reference_number: confidenceLevelSchema.optional(),
      transaction_date: confidenceLevelSchema.optional(),
      status_shown_on_screenshot: confidenceLevelSchema.optional(),
    })
    .nullish()
    .transform((v) => v ?? {}),
});

export type PaymentScreenshotExtraction = z.infer<
  typeof paymentScreenshotExtractionSchema
>;

export const PAYMENT_SCREENSHOT_RESPONSE_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    document_type: {
      type: "string",
      enum: [
        "upi_payment_screenshot",
        "bank_transfer_screenshot",
        "payment_receipt",
        "unsupported",
        "ambiguous",
      ],
    },
    transaction_direction: {
      type: "string",
      enum: ["money_in", "money_out", "unknown"],
    },
    amount_paise: { type: ["integer", "null"] },
    currency: { type: ["string", "null"] },
    payer_name: { type: ["string", "null"] },
    payer_upi_id: { type: ["string", "null"] },
    receiver_name: { type: ["string", "null"] },
    receiver_upi_id: { type: ["string", "null"] },
    transaction_id: { type: ["string", "null"] },
    bank_reference_number: { type: ["string", "null"] },
    transaction_date: { type: ["string", "null"] },
    transaction_time: { type: ["string", "null"] },
    payment_method: {
      type: ["string", "null"],
      enum: ["upi", "bank_transfer", "card", "cash", "cheque", "other", null],
    },
    payment_application: { type: ["string", "null"] },
    bank_name: { type: ["string", "null"] },
    account_holder_name: { type: ["string", "null"] },
    account_number_last4: { type: ["string", "null"] },
    status_shown_on_screenshot: {
      type: ["string", "null"],
      enum: ["completed", "pending", "failed", "unknown", null],
    },
    description: { type: ["string", "null"] },
    missing_fields: {
      type: "array",
      items: { type: "string" },
    },
    field_confidence: {
      type: "object",
      properties: {
        transaction_direction: { type: "string", enum: ["high", "medium", "low"] },
        amount_paise: { type: "string", enum: ["high", "medium", "low"] },
        payer_name: { type: "string", enum: ["high", "medium", "low"] },
        receiver_name: { type: "string", enum: ["high", "medium", "low"] },
        transaction_id: { type: "string", enum: ["high", "medium", "low"] },
        bank_reference_number: { type: "string", enum: ["high", "medium", "low"] },
        transaction_date: { type: "string", enum: ["high", "medium", "low"] },
        status_shown_on_screenshot: { type: "string", enum: ["high", "medium", "low"] },
      },
    },
  },
  required: [
    "document_type",
    "transaction_direction",
    "amount_paise",
    "currency",
    "payer_name",
    "payer_upi_id",
    "receiver_name",
    "receiver_upi_id",
    "transaction_id",
    "bank_reference_number",
    "transaction_date",
    "transaction_time",
    "payment_method",
    "payment_application",
    "bank_name",
    "account_holder_name",
    "account_number_last4",
    "status_shown_on_screenshot",
    "description",
    "missing_fields",
    "field_confidence",
  ],
} as const;

export function formatPaiseToRupeeInput(paise: number | null): string {
  if (paise === null || !Number.isFinite(paise) || paise <= 0) return "";
  const whole = Math.floor(paise / 100);
  const rem = paise % 100;
  return rem === 0 ? String(whole) : `${whole}.${String(rem).padStart(2, "0")}`;
}

export function normalizeExtractedDateForInput(raw: string | null): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    const yyyy = parsed.getFullYear();
    const mm = String(parsed.getMonth() + 1).padStart(2, "0");
    const dd = String(parsed.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }
  return "";
}

export function getLowConfidenceFields(
  extraction: PaymentScreenshotExtraction,
): string[] {
  const low: string[] = [];
  for (const [key, level] of Object.entries(extraction.field_confidence)) {
    if (level === "low") low.push(key);
  }
  return low;
}

/**
 * Resolves the external counterparty (payer for Money In, receiver for Money Out)
 * and own account info without confusing the user's own account with the counterparty.
 */
export function resolveCounterpartyFromExtraction(
  extraction: PaymentScreenshotExtraction,
): {
  counterpartyName: string;
  counterpartyUpiId: string;
  ownAccountNote: string;
} {
  const isIn = extraction.transaction_direction === "money_in";
  const isUnknown = extraction.transaction_direction === "unknown";

  const counterpartyName = isUnknown
    ? (extraction.receiver_name ?? extraction.payer_name ?? "").trim()
    : isIn
      ? (extraction.payer_name ?? "").trim()
      : (extraction.receiver_name ?? "").trim();

  const counterpartyUpiId = isUnknown
    ? (extraction.receiver_upi_id ?? extraction.payer_upi_id ?? "").trim()
    : isIn
      ? (extraction.payer_upi_id ?? "").trim()
      : (extraction.receiver_upi_id ?? "").trim();

  const ownName = isUnknown
    ? (extraction.account_holder_name ?? "").trim()
    : isIn
      ? (extraction.receiver_name ?? extraction.account_holder_name ?? "").trim()
      : (extraction.payer_name ?? extraction.account_holder_name ?? "").trim();
  const ownUpi = isUnknown
    ? ""
    : isIn
      ? (extraction.receiver_upi_id ?? "").trim()
      : (extraction.payer_upi_id ?? "").trim();

  const ownParts: string[] = [];
  if (ownName) ownParts.push(`${isIn ? "Receiving" : "Sending"} Account: ${ownName}`);
  if (ownUpi) ownParts.push(`Own UPI: ${ownUpi}`);
  if (extraction.account_number_last4) {
    ownParts.push(`A/c ****${extraction.account_number_last4.replace(/\D/g, "").slice(-4)}`);
  }

  return {
    counterpartyName,
    counterpartyUpiId,
    ownAccountNote: ownParts.join(" · "),
  };
}

/**
 * Determines whether an AI extraction is clear, high-confidence, and completed
 * enough for automatic transaction creation without manual confirmation.
 */
export function evaluateAutoRecordEligibility(
  extraction: PaymentScreenshotExtraction,
): {
  autoRecord: boolean;
  reasons: string[];
} {
  const reasons: string[] = [];

  if (
    extraction.document_type === "unsupported" ||
    extraction.document_type === "ambiguous"
  ) {
    reasons.push("Screenshot is not a clear payment confirmation.");
  }

  if (extraction.status_shown_on_screenshot !== "completed") {
    reasons.push(
      `Payment status is ${extraction.status_shown_on_screenshot ?? "unclear"} (not completed).`,
    );
  }

  if (
    extraction.transaction_direction !== "money_in" &&
    extraction.transaction_direction !== "money_out"
  ) {
    reasons.push("Transaction direction (Money In vs Money Out) is unclear.");
  }

  if (extraction.amount_paise === null || extraction.amount_paise <= 0) {
    reasons.push("Payment amount is missing or unclear.");
  }

  const { counterpartyName, counterpartyUpiId } =
    resolveCounterpartyFromExtraction(extraction);
  if (!counterpartyName && !counterpartyUpiId) {
    reasons.push("Counterparty (payer/receiver) could not be identified.");
  }

  const criticalLow = ["transaction_direction", "amount_paise", "status_shown_on_screenshot"].filter(
    (k) =>
      extraction.field_confidence[
        k as keyof typeof extraction.field_confidence
      ] === "low",
  );
  if (criticalLow.length > 0) {
    reasons.push(`Low confidence on: ${criticalLow.join(", ")}.`);
  }

  return {
    autoRecord: reasons.length === 0,
    reasons,
  };
}

/**
 * Maps any Gemini extraction into pre-filled UI review defaults so no extracted
 * field is ever left blank when Gemini returned a usable value.
 */
export function buildAiReviewDefaults(
  extraction: PaymentScreenshotExtraction,
): {
  direction: "in" | "out";
  directionUncertain: boolean;
  amountInrInput: string;
  counterpartyName: string;
  counterpartyUpiId: string;
  referenceNumber: string;
  transactionDate: string;
  paymentMethod: "upi" | "bank_transfer" | "card" | "cash" | "cheque" | "other";
  description: string;
  status: "recorded" | "pending";
} {
  const direction: "in" | "out" =
    extraction.transaction_direction === "money_in" ? "in" : "out";
  const directionUncertain = extraction.transaction_direction === "unknown";
  const { counterpartyName, counterpartyUpiId } =
    resolveCounterpartyFromExtraction(extraction);

  const amountInrInput = formatPaiseToRupeeInput(extraction.amount_paise);
  const referenceNumber = (
    extraction.bank_reference_number ||
    extraction.transaction_id ||
    ""
  ).trim();
  const transactionDate =
    normalizeExtractedDateForInput(extraction.transaction_date) ||
    new Date().toISOString().slice(0, 10);
  const paymentMethod = extraction.payment_method ?? "upi";
  const partyFallback = counterpartyName || counterpartyUpiId;
  const description = (
    extraction.description ||
    (partyFallback
      ? `${direction === "in" ? "Received from" : "Paid to"} ${partyFallback}`
      : "")
  ).trim();
  const status =
    extraction.status_shown_on_screenshot === "completed"
      ? "recorded"
      : "pending";

  return {
    direction,
    directionUncertain,
    amountInrInput,
    counterpartyName: partyFallback,
    counterpartyUpiId,
    referenceNumber,
    transactionDate,
    paymentMethod,
    description,
    status,
  };
}

