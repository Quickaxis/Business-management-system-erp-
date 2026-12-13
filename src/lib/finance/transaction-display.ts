import type { TransactionRecord } from "../../types/workspace.ts";

const GENERIC_TRANSACTION_LABELS = new Set([
  "",
  "payment",
  "receipt",
  "transaction",
  "general",
]);

function isGenericLabel(value: string | null | undefined): boolean {
  const clean = (value ?? "").trim().toLowerCase();
  return GENERIC_TRANSACTION_LABELS.has(clean);
}

export interface ExtractedCounterpartyFromNotes {
  name: string | null;
  phone: string | null;
  cleanedNotes: string | null;
}

/**
 * Extracts structured `Contact: Name (Phone)` or `Contact: Name` metadata from
 * transaction notes without altering historical rows, and returns the remaining
 * user notes with the `Contact:` segment stripped to avoid duplication.
 */
export function extractCounterpartyFromNotes(
  notes: string | null | undefined,
): ExtractedCounterpartyFromNotes {
  if (!notes || !notes.trim()) {
    return { name: null, phone: null, cleanedNotes: null };
  }

  let name: string | null = null;
  let phone: string | null = null;
  const remainingParts: string[] = [];

  for (const rawPart of notes.split("|")) {
    const part = rawPart.trim();
    if (!part) continue;

    const contactMatch = part.match(/^Contact:\s*(.+)$/i);
    if (contactMatch && !name) {
      const body = contactMatch[1].trim();
      const withPhone = body.match(/^(.+?)\s*\(([^()]+)\)\s*$/);
      if (withPhone) {
        name = withPhone[1].trim() || null;
        phone = withPhone[2].trim() || null;
      } else {
        name = body || null;
      }
      continue;
    }

    remainingParts.push(part);
  }

  return {
    name,
    phone,
    cleanedNotes: remainingParts.length > 0 ? remainingParts.join(" | ") : null,
  };
}

export function resolveTransactionPersonName(
  personName: string | null | undefined,
  notes: string | null | undefined,
): string | null {
  const direct = personName?.trim();
  if (direct) return direct;
  return extractCounterpartyFromNotes(notes).name;
}

export interface TransactionDisplayInput {
  direction: TransactionRecord["direction"];
  personName?: string | null;
  purpose?: string | null;
  category?: string | null;
  notes?: string | null;
}

export interface ResolvedTransactionDisplay {
  /** Primary display title: counterparty name if present, else meaningful purpose/category. */
  title: string;
  /** Resolved counterparty name (linked person or structured Contact in notes), or null. */
  counterpartyName: string | null;
  /** Resolved counterparty phone from structured Contact metadata if present. */
  counterpartyPhone: string | null;
  /** Meaningful category label (never generic "Payment" or "Receipt"). */
  categoryLabel: string;
  /** Meaningful purpose/description label (never generic "Payment" or "Receipt"). */
  purposeLabel: string;
  /** "Money Received" or "Money Paid". */
  directionLabel: "Money Received" | "Money Paid";
  /** "+" for Money In, "-" for Money Out. */
  amountSign: "+" | "-";
  /** Notes with any `Contact: ...` metadata stripped so it is never duplicated. */
  cleanedNotes: string | null;
}

/**
 * Single source of truth for displaying a transaction's title, counterparty,
 * category, direction label, and sign across all lists, detail views, and PDFs.
 */
export function resolveTransactionDisplay(
  tx: TransactionDisplayInput,
): ResolvedTransactionDisplay {
  const fromNotes = extractCounterpartyFromNotes(tx.notes);
  const counterpartyName = tx.personName?.trim() || fromNotes.name || null;
  const counterpartyPhone = fromNotes.phone;

  const rawPurpose = tx.purpose?.trim() ?? "";
  const rawCategory = tx.category?.trim() ?? "";

  const defaultFallback =
    tx.direction === "in" ? "General Income" : "General Expense";

  const categoryLabel = !isGenericLabel(rawCategory)
    ? rawCategory
    : !isGenericLabel(rawPurpose)
      ? rawPurpose
      : defaultFallback;

  const purposeLabel = !isGenericLabel(rawPurpose)
    ? rawPurpose
    : categoryLabel;

  const title = counterpartyName || purposeLabel;

  return {
    title,
    counterpartyName,
    counterpartyPhone,
    categoryLabel,
    purposeLabel,
    directionLabel: tx.direction === "in" ? "Money Received" : "Money Paid",
    amountSign: tx.direction === "in" ? "+" : "-",
    cleanedNotes: fromNotes.cleanedNotes,
  };
}
