import { toPaise } from "./financial-rules.ts";
import { parsePaymentDateTime } from "../date/payment-datetime.ts";
import type {
  TransactionRecord,
  Workspace,
  WorkspaceVoucherBranding,
} from "../../types/workspace.ts";

export type VoucherIdentityMode = "company" | "personal";

export interface ResolvedVoucherIdentity {
  mode: VoucherIdentityMode;
  headerTitle: string;
  subtitle: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  website?: string | null;
  gstin: string | null;
  signatoryName?: string | null;
  logoDataUrl: string | null;
}

const ONES = [
  "",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
] as const;

const TENS = [
  "",
  "",
  "Twenty",
  "Thirty",
  "Forty",
  "Fifty",
  "Sixty",
  "Seven" + "ty",
  "Eighty",
  "Ninety",
] as const;

function twoDigitsToWords(n: number): string {
  if (n === 0) return "";
  if (n < 20) return ONES[n] ?? "";
  const ten = Math.floor(n / 10);
  const one = n % 10;
  return one > 0 ? `${TENS[ten]} ${ONES[one]}` : (TENS[ten] ?? "");
}

function threeDigitsToWords(n: number): string {
  const hundred = Math.floor(n / 100);
  const rem = n % 100;
  const parts: string[] = [];
  if (hundred > 0) {
    parts.push(`${ONES[hundred]} Hundred`);
  }
  if (rem > 0) {
    parts.push(twoDigitsToWords(rem));
  }
  return parts.join(" ");
}

function integerToIndianWords(num: number): string {
  if (num === 0) return "Zero";
  if (num < 0) return `Minus ${integerToIndianWords(Math.abs(num))}`;

  const parts: string[] = [];
  let rem = Math.floor(num);

  const crore = Math.floor(rem / 10_000_000);
  if (crore > 0) {
    parts.push(`${integerToIndianWords(crore)} Crore`);
    rem %= 10_000_000;
  }

  const lakh = Math.floor(rem / 100_000);
  if (lakh > 0) {
    parts.push(`${twoDigitsToWords(lakh)} Lakh`);
    rem %= 100_000;
  }

  const thousand = Math.floor(rem / 1000);
  if (thousand > 0) {
    parts.push(`${twoDigitsToWords(thousand)} Thousand`);
    rem %= 1000;
  }

  if (rem > 0) {
    parts.push(threeDigitsToWords(rem));
  }

  return parts.join(" ").trim();
}

/**
 * Converts a monetary amount into Indian Rupee words (Lakhs & Crores system),
 * preserving paise accuracy via integer paise arithmetic.
 */
export function amountToIndianWords(amount: number): string {
  const paiseTotal = Math.max(0, toPaise(amount));
  const rupees = Math.floor(paiseTotal / 100);
  const paise = paiseTotal % 100;

  const rupeeLabel = rupees === 1 ? "Rupee" : "Rupees";
  const rupeeWords = `${integerToIndianWords(rupees)} ${rupeeLabel}`;

  if (paise === 0) {
    return `${rupeeWords} Only`;
  }
  const paiseLabel = paise === 1 ? "Paise" : "Paise";
  return `${rupeeWords} and ${twoDigitsToWords(paise)} ${paiseLabel} Only`;
}

/**
 * Produces a deterministic, unique corporate payment voucher number
 * directly from the saved transaction ID and date without mutating the database.
 */
export function formatVoucherNumber(
  transactionId: string,
  transactionDateIso: string,
): string {
  const { dateYmd } = parsePaymentDateTime(transactionDateIso);
  const ym = /^\d{4}-\d{2}/.test(dateYmd)
    ? dateYmd.slice(0, 7).replace("-", "")
    : "000000";
  const cleanHex = transactionId.replace(/[^a-fA-F0-9]/g, "").slice(0, 6).toUpperCase();
  return `PV-${ym}-${cleanHex || "000000"}`;
}

/**
 * Produces a deterministic, unique payment receipt number for Money In transactions.
 */
export function formatReceiptNumber(
  transactionId: string,
  transactionDateIso: string,
): string {
  const { dateYmd } = parsePaymentDateTime(transactionDateIso);
  const ym = /^\d{4}-\d{2}/.test(dateYmd)
    ? dateYmd.slice(0, 7).replace("-", "")
    : "000000";
  const cleanHex = transactionId.replace(/[^a-fA-F0-9]/g, "").slice(0, 6).toUpperCase();
  return `RCPT-${ym}-${cleanHex || "000000"}`;
}

/**
 * Formats INR currency safely using ASCII characters supported by Standard PDF WinAnsi fonts.
 */
export function formatInrForPdf(amount: number): string {
  const exact = toPaise(amount) / 100;
  const formatted = new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(exact);
  return `INR ${formatted}`;
}

/**
 * Normalizes text so WinAnsi StandardFonts inside pdf-lib never throw encoding errors
 * on special symbols (e.g., ₹, smart quotes, em-dashes, or unsupported Unicode).
 */
export function sanitizePdfText(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .replace(/\u20B9/g, "Rs. ")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u00A0/g, " ")
    .replace(/[^\x20-\x7E\xA1-\xFF\n]/g, "")
    .trim();
}

/**
 * Builds read-only voucher header branding strictly from real workspace/owner records.
 * Never invents missing company or personal details and never alters transaction ownership.
 */
export function resolveVoucherIdentity({
  mode,
  companyWorkspace,
  branding,
  ownerFullName,
  ownerEmail,
}: {
  mode: VoucherIdentityMode;
  companyWorkspace?: Workspace | null;
  branding?: WorkspaceVoucherBranding | null;
  ownerFullName: string;
  ownerEmail?: string | null;
}): ResolvedVoucherIdentity {
  if (mode === "personal") {
    const emailFallback = ownerEmail?.split("@")[0]?.trim() || "";
    const personalName =
      branding?.legalOrDisplayName?.trim() ||
      ownerFullName.trim() ||
      emailFallback ||
      "Account Holder";
    return {
      mode: "personal",
      headerTitle: personalName,
      subtitle: null,
      address: branding?.address ?? null,
      phone: branding?.phone ?? null,
      email: branding?.email ?? (ownerEmail?.trim() || null),
      website: branding?.website ?? null,
      gstin: null,
      signatoryName: branding?.signatoryName ?? null,
      logoDataUrl: null,
    };
  }

  const companyName =
    branding?.legalOrDisplayName?.trim() ||
    companyWorkspace?.name?.trim() ||
    "Company Workspace";

  return {
    mode: "company",
    headerTitle: companyName,
    subtitle: companyWorkspace?.businessType?.trim() || null,
    address: branding?.address ?? null,
    phone: branding?.phone ?? null,
    email: branding?.email ?? null,
    website: branding?.website ?? null,
    gstin: branding?.gstin ?? null,
    signatoryName: branding?.signatoryName ?? null,
    logoDataUrl: branding?.logoDataUrl ?? null,
  };
}

/**
 * Generates a meaningful receipt filename from actual transaction details,
 * e.g. `BizFlow-Receipt-115-321275003379.pdf`.
 */
export function buildTransactionReceiptFileName(
  transaction: Pick<TransactionRecord, "id" | "amount" | "referenceNumber">,
  fallbackNumber?: string,
): string {
  const numAmount = Number(transaction.amount);
  const amountPart = Number.isFinite(numAmount)
    ? String(Math.round(numAmount * 100) / 100).replace(/[^0-9.]/g, "")
    : "0";
  const rawRef =
    transaction.referenceNumber?.trim() ||
    fallbackNumber?.trim() ||
    transaction.id.slice(0, 8);
  const refPart = rawRef.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32) || "TX";
  return `BizFlow-Receipt-${amountPart}-${refPart}.pdf`;
}


