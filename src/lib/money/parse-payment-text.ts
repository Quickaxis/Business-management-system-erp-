import { z } from "zod";
import type { PaymentMethod, Workspace } from "../../types/workspace.ts";

export const paymentTextExtractionSchema = z.object({
  amount: z.number().positive().nullable().catch(null),
  direction: z.enum(["in", "out"]).nullable().catch(null),
  personName: z.string().trim().min(1).max(120).nullable().catch(null),
  workspaceName: z.string().trim().min(1).max(120).nullable().catch(null),
  purpose: z.string().trim().min(1).max(120).nullable().catch(null),
  paymentMethod: z
    .enum(["cash", "upi", "bank", "card"])
    .nullable()
    .catch(null),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .catch(null),
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .catch(null),
  referenceNumber: z.string().trim().min(1).max(120).nullable().catch(null),
  notes: z.string().trim().min(1).max(400).nullable().catch(null),
});

export type PaymentTextExtraction = z.infer<typeof paymentTextExtractionSchema>;

export const PAYMENT_TEXT_RESPONSE_JSON_SCHEMA = {
  type: "object",
  properties: {
    amount: { type: ["number", "null"] },
    direction: { type: ["string", "null"], enum: ["in", "out", null] },
    personName: { type: ["string", "null"] },
    workspaceName: { type: ["string", "null"] },
    purpose: { type: ["string", "null"] },
    paymentMethod: {
      type: ["string", "null"],
      enum: ["cash", "upi", "bank", "card", null],
    },
    date: { type: ["string", "null"] },
    time: { type: ["string", "null"] },
    referenceNumber: { type: ["string", "null"] },
    notes: { type: ["string", "null"] },
  },
  required: [
    "amount",
    "direction",
    "personName",
    "workspaceName",
    "purpose",
    "paymentMethod",
    "date",
    "time",
    "referenceNumber",
    "notes",
  ],
  additionalProperties: false,
} as const;

export interface ParseablePersonCandidate {
  id: string;
  fullName: string;
  mobile: string | null;
}

export interface WorkspaceResolutionResult {
  matchedWorkspaceId: string | null;
  ambiguousWorkspaces: Workspace[];
}

export interface PersonResolutionResult {
  matchedPersonId: string | null;
  matchedPersonName: string | null;
  ambiguousPeople: ParseablePersonCandidate[];
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function resolveWorkspaceCandidates(
  extractedName: string | null | undefined,
  workspaces: Workspace[],
): WorkspaceResolutionResult {
  const selectable = workspaces.filter((w) => w.kind !== "consolidated");
  if (!extractedName) {
    return { matchedWorkspaceId: null, ambiguousWorkspaces: [] };
  }
  const needle = normalizeToken(extractedName);
  if (!needle) {
    return { matchedWorkspaceId: null, ambiguousWorkspaces: [] };
  }

  if (needle === "general" || needle === "personal") {
    const personal = selectable.filter((w) => w.kind === "personal");
    if (personal.length === 1) {
      return { matchedWorkspaceId: personal[0]!.id, ambiguousWorkspaces: [] };
    }
  }

  const exact = selectable.filter((w) => normalizeToken(w.name) === needle);
  if (exact.length === 1) {
    return { matchedWorkspaceId: exact[0]!.id, ambiguousWorkspaces: [] };
  }
  if (exact.length > 1) {
    return { matchedWorkspaceId: null, ambiguousWorkspaces: exact };
  }

  const partial = selectable.filter((w) => {
    const hay = normalizeToken(w.name);
    return hay.includes(needle) || needle.includes(hay);
  });
  if (partial.length === 1) {
    return { matchedWorkspaceId: partial[0]!.id, ambiguousWorkspaces: [] };
  }
  if (partial.length > 1) {
    return { matchedWorkspaceId: null, ambiguousWorkspaces: partial };
  }

  return { matchedWorkspaceId: null, ambiguousWorkspaces: [] };
}

export function resolvePersonCandidates(
  extractedName: string | null | undefined,
  people: ParseablePersonCandidate[],
): PersonResolutionResult {
  if (!extractedName) {
    return {
      matchedPersonId: null,
      matchedPersonName: null,
      ambiguousPeople: [],
    };
  }
  const needle = normalizeToken(extractedName);
  if (!needle) {
    return {
      matchedPersonId: null,
      matchedPersonName: null,
      ambiguousPeople: [],
    };
  }

  const exact = people.filter((p) => normalizeToken(p.fullName) === needle);
  if (exact.length === 1) {
    return {
      matchedPersonId: exact[0]!.id,
      matchedPersonName: exact[0]!.fullName,
      ambiguousPeople: [],
    };
  }
  if (exact.length > 1) {
    return {
      matchedPersonId: null,
      matchedPersonName: null,
      ambiguousPeople: exact,
    };
  }

  const partial = people.filter((p) => {
    const hay = normalizeToken(p.fullName);
    return hay.includes(needle) || needle.includes(hay);
  });
  if (partial.length === 1) {
    return {
      matchedPersonId: partial[0]!.id,
      matchedPersonName: partial[0]!.fullName,
      ambiguousPeople: [],
    };
  }
  if (partial.length > 1) {
    return {
      matchedPersonId: null,
      matchedPersonName: null,
      ambiguousPeople: partial,
    };
  }

  return {
    matchedPersonId: null,
    matchedPersonName: null,
    ambiguousPeople: [],
  };
}

export function resolvePurposeMatch(
  extractedPurpose: string | null | undefined,
  availablePurposes: string[],
): string | null {
  if (!extractedPurpose) return null;
  const clean = extractedPurpose.trim();
  if (!clean) return null;
  const needle = normalizeToken(clean);
  const matched = availablePurposes.find((p) => normalizeToken(p) === needle);
  return matched ?? clean;
}

export function buildPaymentTextPrompt(input: {
  text: string;
  todayIso: string;
  workspaceNames: string[];
  purposeNames: string[];
}): string {
  const wsList = input.workspaceNames.filter(Boolean);
  const purposeList = input.purposeNames.filter(Boolean);
  return [
    "You extract structured Indian business payment details from a short natural-language note.",
    "The user may write in English, Hindi, Hinglish (Hindi in Latin script), Assamese, or mixed languages.",
    "NEVER invent missing values. If a field is not explicitly stated or clearly implied, return null for that field.",
    "",
    "Rules:",
    "- amount: positive number in INR (e.g. 5000, 1200). Support ₹, Rs, रुपये, k (e.g. 5k -> 5000). Return null if no valid amount is present.",
    '- direction: infer from transaction meaning: "out" when paying/giving/spending (e.g. paid, sent, spent, payment to, ko diya, ko diye, diya, diye, दिया, दिये, दिए, खर्च, भुगतान, দিয়া); "in" when receiving/earning (e.g. received, got, mila, mile, aaya, se mila, se aaya, मिला, मिले, आया, प्राप्त, পালোঁ). Return null if unclear.',
    `- workspaceName: match one of the user's companies/workspaces ONLY if mentioned: ${wsList.join(", ") || "General"}. NEVER put a company/workspace name into personName or purpose. Return null if not mentioned.`,
    "- personName: counterparty person/vendor/customer name ONLY (never a company/workspace name, never a purpose). Return null if none.",
    `- purpose: short purpose/category label (prefer matching: ${purposeList.join(", ")} if applicable, otherwise concise title-cased label like Food, Labour, Travel, Office Supplies, Business Income). Return null if unclear.`,
    '- paymentMethod: one of "cash", "upi", "bank", "card" ONLY if explicitly mentioned (cash/नकद -> cash; upi/gpay/phonepe/paytm -> upi; bank/neft/imps/rtgs/bank transfer -> bank; card -> card). Return null if not mentioned.',
    `- date: YYYY-MM-DD ONLY if a date or relative day (today, yesterday/kal/कल, tomorrow) is mentioned (today is ${input.todayIso}). Otherwise null.`,
    "- time: HH:MM (24-hour) ONLY if a time is mentioned. Otherwise null.",
    "- referenceNumber: UTR/transaction reference ONLY if explicitly provided. Otherwise null.",
    "- notes: short extra context if any useful detail remains, else null.",
    "",
    `User input: ${JSON.stringify(input.text)}`,
  ].join("\n");
}

/**
 * Strips markdown code fences if Gemini wraps JSON output, and parses safely.
 */
export function parseGeminiJsonText(rawText: string): unknown {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  return JSON.parse(cleaned);
}

/**
 * Prevents company/workspace names from leaking into personName or purpose.
 */
export function sanitizeExtractedPaymentFields(
  extracted: PaymentTextExtraction,
  workspaces: Workspace[],
): PaymentTextExtraction {
  const selectable = workspaces.filter((w) => w.kind !== "consolidated");
  const wsMatchFromPerson = extracted.personName
    ? selectable.find(
        (w) => normalizeToken(w.name) === normalizeToken(extracted.personName!),
      )
    : undefined;

  let nextWorkspaceName = extracted.workspaceName;
  let nextPersonName = extracted.personName;
  let nextPurpose = extracted.purpose;

  if (wsMatchFromPerson) {
    if (!nextWorkspaceName) {
      nextWorkspaceName = wsMatchFromPerson.name;
    }
    nextPersonName = null;
  }

  if (nextPurpose) {
    const wsMatchFromPurpose = selectable.find(
      (w) => normalizeToken(w.name) === normalizeToken(nextPurpose!),
    );
    if (wsMatchFromPurpose) {
      if (!nextWorkspaceName) {
        nextWorkspaceName = wsMatchFromPurpose.name;
      }
      nextPurpose = null;
    }
  }

  return {
    ...extracted,
    workspaceName: nextWorkspaceName,
    personName: nextPersonName,
    purpose: nextPurpose,
  };
}

export function formatParsedPaymentSummaryWarnings(
  extracted: PaymentTextExtraction,
  personRes: PersonResolutionResult,
  wsRes: WorkspaceResolutionResult,
): string[] {
  const prompts: string[] = [];
  if (extracted.amount === null) {
    prompts.push("Amount was not clear — please enter the ₹ amount.");
  }
  if (extracted.direction === null) {
    prompts.push("Please confirm whether this is Money Out or Money In.");
  }
  if (wsRes.ambiguousWorkspaces.length > 1) {
    prompts.push("Multiple companies matched — please pick the right company.");
  }
  if (personRes.ambiguousPeople.length > 1) {
    prompts.push("Multiple BizFlow contacts matched — please confirm who.");
  }
  if (
    extracted.paymentMethod !== null &&
    !["cash", "upi", "bank", "card"].includes(extracted.paymentMethod)
  ) {
    prompts.push("Please confirm the payment method.");
  }
  return prompts;
}

export type SupportedParsedMethod = Extract<
  PaymentMethod,
  "cash" | "upi" | "bank" | "card"
>;
