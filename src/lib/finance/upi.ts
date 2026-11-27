import type { PersonRecord, PersonUpiRecord } from "../../types/workspace.ts";

export interface UpiPaymentUriInput {
  upiId: string;
  payeeName?: string | null;
  amount?: number | string | null;
  note?: string | null;
  currency?: string;
}

/**
 * Validates and builds a standard NPCI `upi://pay` deep link for installed UPI apps.
 * `pa`, `pn`, and `cu` are included; `am` and `tn` are omitted when not specified.
 * Never marks a payment paid, completed, or verified.
 */
export function buildUpiPaymentUri(input: UpiPaymentUriInput): string | null {
  const pa = input.upiId.trim();
  if (!pa || !pa.includes("@") || /\s/.test(pa)) {
    return null;
  }

  const params = new URLSearchParams();
  params.set("pa", pa);

  const pn = input.payeeName?.trim();
  if (pn) {
    params.set("pn", pn.slice(0, 80));
  }

  if (input.amount !== undefined && input.amount !== null && input.amount !== "") {
    const parsed =
      typeof input.amount === "number" ? input.amount : Number(String(input.amount).trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      params.set("am", parsed.toFixed(2));
    }
  }

  params.set("cu", (input.currency || "INR").toUpperCase());

  const tn = input.note?.trim();
  if (tn) {
    params.set("tn", tn.slice(0, 80));
  }

  // Prefer RFC 3986 `%20` over `+` for broad compatibility across Android UPI apps.
  return `upi://pay?${params.toString().replace(/\+/g, "%20")}`;
}

/**
 * Selects the best saved active UPI account for a person (preferring workspace match and default flag).
 */
export function selectPreferredUpiAccount(
  accounts: PersonUpiRecord[] | undefined,
  preferredWorkspaceId?: string,
): PersonUpiRecord | null {
  if (!accounts || accounts.length === 0) return null;
  const active = accounts.filter((a) => a.isActive);
  if (active.length === 0) return null;

  if (preferredWorkspaceId) {
    const wsMatches = active.filter((a) => a.workspaceId === preferredWorkspaceId);
    if (wsMatches.length > 0) {
      return wsMatches.find((a) => a.isDefault) ?? wsMatches[0];
    }
  }

  return active.find((a) => a.isDefault) ?? active[0];
}

export type DirectPersonUpiIntentResult =
  | {
      ok: true;
      uri: string;
      upiAccount: PersonUpiRecord;
    }
  | {
      ok: false;
      reason: "missing_upi" | "invalid_upi";
    };

/**
 * Resolves a contact's preferred active UPI ID and builds a direct `upi://pay` URI
 * with `pa`, `pn`, and `cu=INR` (without requiring amount or transaction note).
 */
export function buildDirectPersonUpiIntent(
  person: Pick<PersonRecord, "fullName" | "upiAccounts">,
  preferredWorkspaceId?: string,
): DirectPersonUpiIntentResult {
  const preferred = selectPreferredUpiAccount(
    person.upiAccounts,
    preferredWorkspaceId,
  );
  if (!preferred) {
    return { ok: false, reason: "missing_upi" };
  }
  const uri = buildUpiPaymentUri({
    upiId: preferred.upiId,
    payeeName: person.fullName,
    currency: "INR",
  });
  if (!uri) {
    return { ok: false, reason: "invalid_upi" };
  }
  return { ok: true, uri, upiAccount: preferred };
}

