export interface ContactMatchPerson {
  id: string;
  fullName: string;
  mobile: string | null;
  role?: string | null;
}

/**
 * Validates & sanitizes a contact display name returned by Android Contacts Provider.
 * Rejects blank strings, punctuation-only strings ("."), and system/permission placeholders.
 */
export function sanitizePickedContactName(raw: string | null | undefined): string {
  if (!raw) return "";
  const cleaned = raw.trim().replace(/\s+/g, " ");
  if (!cleaned) return "";
  // Reject punctuation/whitespace-only names such as "." or "---"
  if (cleaned.replace(/[\p{P}\p{S}\s]+/gu, "").length === 0) {
    return "";
  }
  const lower = cleaned.toLowerCase();
  if (
    cleaned.includes("🔒") ||
    lower.includes("permission required") ||
    lower === "required"
  ) {
    return "";
  }
  return cleaned;
}

/**
 * Normalizes Indian and international phone numbers safely without assuming
 * every international number is Indian:
 * - Strips spaces, hyphens, brackets, and dots
 * - +91XXXXXXXXXX / 91XXXXXXXXXX (12 digits) / 0XXXXXXXXXX (11 digits) / XXXXXXXXXX (10 digits)
 *   all normalize to "+91XXXXXXXXXX"
 * - Non-Indian international numbers (+1..., +44..., etc.) preserve their country code ("+1...")
 * - Numbers shorter than 7 digits return "" to prevent partial-number false matches.
 */
export function normalizePhoneKey(phone: string | null | undefined): string {
  if (!phone) return "";
  const trimmed = phone.trim().replace(/[\s\-().]/g, "");
  if (!trimmed) return "";

  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 7) return "";

  if (hasPlus) {
    if (digits.startsWith("91") && digits.length === 12) {
      return `+91${digits.slice(2)}`;
    }
    return `+${digits}`;
  }

  if (digits.length === 10) {
    return `+91${digits}`;
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    return `+91${digits.slice(1)}`;
  }
  if (digits.length === 12 && digits.startsWith("91")) {
    return `+91${digits.slice(2)}`;
  }
  if (digits.length > 10) {
    return `+${digits}`;
  }
  return digits;
}

/**
 * Legacy helper preserved for callers/tests expecting 10-digit Indian numbers
 * while still preserving non-Indian international country codes.
 */
export function normalizePhoneDigits10(
  phone: string | null | undefined,
): string {
  const key = normalizePhoneKey(phone);
  if (!key) return "";
  if (key.startsWith("+91") && key.length === 13) {
    return key.slice(3);
  }
  return key;
}

export function extractNormalizedPhoneSet(
  primaryPhone: string | null | undefined,
  extraPhones?: (string | null | undefined)[],
): string[] {
  const seen = new Set<string>();
  const rawList = [primaryPhone, ...(extraPhones ?? [])];
  for (const raw of rawList) {
    if (!raw) continue;
    for (const part of raw.split(/[,;/|\n]+/)) {
      const norm = normalizePhoneKey(part);
      if (norm) seen.add(norm);
    }
  }
  return Array.from(seen);
}

export interface ContactMatchOutcome {
  kind: "exact" | "ambiguous" | "none";
  matches: ContactMatchPerson[];
}

/**
 * Matches a phone number against BizFlow People strictly by exact normalized phone key.
 * Never matches on partial numbers and never arbitrarily picks when multiple people share a number.
 */
export function matchContactByPhone(
  phone: string | null | undefined,
  people: ContactMatchPerson[],
): ContactMatchOutcome {
  const keys = extractNormalizedPhoneSet(phone);
  if (keys.length === 0) {
    return { kind: "none", matches: [] };
  }
  const matched = people.filter((p) => {
    const personKeys = extractNormalizedPhoneSet(p.mobile);
    return personKeys.some((k) => keys.includes(k));
  });
  if (matched.length === 1) {
    return { kind: "exact", matches: matched };
  }
  if (matched.length > 1) {
    return { kind: "ambiguous", matches: matched };
  }
  return { kind: "none", matches: [] };
}

/**
 * Matches a phone contact against BizFlow People by normalized phone numbers first,
 * or exact normalized name only when no phone number is available.
 * Never creates automatic duplicates or partial-number false matches.
 */
export function matchPhoneContactToBizFlowPeople(
  pickedName: string | null | undefined,
  pickedPhone: string | null | undefined,
  people: ContactMatchPerson[],
  extraPhones?: string[],
): ContactMatchOutcome {
  const pickedPhones = extractNormalizedPhoneSet(pickedPhone, extraPhones);
  if (pickedPhones.length > 0) {
    const phoneMatches = people.filter((p) => {
      const personPhones = extractNormalizedPhoneSet(p.mobile);
      return personPhones.some((num) => pickedPhones.includes(num));
    });
    if (phoneMatches.length === 1) {
      return { kind: "exact", matches: phoneMatches };
    }
    if (phoneMatches.length > 1) {
      return { kind: "ambiguous", matches: phoneMatches };
    }
    return { kind: "none", matches: [] };
  }

  const cleanName = (pickedName ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (cleanName.length >= 2) {
    const exactNameMatches = people.filter(
      (p) => p.fullName.trim().toLowerCase().replace(/\s+/g, " ") === cleanName,
    );
    if (exactNameMatches.length === 1) {
      return { kind: "exact", matches: exactNameMatches };
    }
    if (exactNameMatches.length > 1) {
      return { kind: "ambiguous", matches: exactNameMatches };
    }

    const partialNameMatches = people.filter((p) => {
      const hay = p.fullName.trim().toLowerCase().replace(/\s+/g, " ");
      return hay.length >= 2 && (hay.includes(cleanName) || cleanName.includes(hay));
    });
    if (partialNameMatches.length > 0) {
      return {
        kind: partialNameMatches.length === 1 ? "exact" : "ambiguous",
        matches: partialNameMatches,
      };
    }
  }

  return { kind: "none", matches: [] };
}

export interface UnifiedSelectableContact {
  key: string;
  name: string;
  phone: string;
  normalizedPhone: string;
  matchedPersonId: string | null;
  source: "bizflow" | "phone";
}

/**
 * Merges BizFlow People and local Android phone contacts into a single
 * deduplicated, alphabetically sorted contact list.
 * - Preserves multiple distinct phone numbers per contact.
 * - Deduplicates formatting differences (+91, 91, 0, spaces, hyphens).
 * - Associates matchedPersonId ONLY when a phone number maps 1:1 to a BizFlow person.
 */
export function mergeUnifiedContacts(params: {
  bizFlowPeople: ContactMatchPerson[];
  localContacts: { id: string; name: string; phone: string }[];
}): UnifiedSelectableContact[] {
  const result: UnifiedSelectableContact[] = [];
  const seenPhoneKeys = new Set<string>();
  const seenNameOnlyKeys = new Set<string>();

  // 1. Include existing BizFlow People first
  for (const person of params.bizFlowPeople) {
    const cleanName = person.fullName.trim() || "Unnamed Contact";
    const rawMobile = (person.mobile ?? "").trim();
    const normKeys = extractNormalizedPhoneSet(rawMobile);

    if (normKeys.length > 0) {
      const primaryKey = normKeys[0];
      normKeys.forEach((k) => seenPhoneKeys.add(k));
      result.push({
        key: `bf-${person.id}`,
        name: cleanName,
        phone: rawMobile,
        normalizedPhone: primaryKey,
        matchedPersonId: person.id,
        source: "bizflow",
      });
    } else {
      const nameKey = cleanName.toLowerCase().replace(/\s+/g, " ");
      if (!seenNameOnlyKeys.has(nameKey)) {
        seenNameOnlyKeys.add(nameKey);
        result.push({
          key: `bf-${person.id}`,
          name: cleanName,
          phone: "",
          normalizedPhone: "",
          matchedPersonId: person.id,
          source: "bizflow",
        });
      }
    }
  }

  // 2. Merge local device contacts, deduplicating normalized numbers
  for (let i = 0; i < params.localContacts.length; i += 1) {
    const c = params.localContacts[i];
    const phone = c.phone.trim();
    const norm = normalizePhoneKey(phone);
    if (!phone) continue;

    if (norm && seenPhoneKeys.has(norm)) {
      continue;
    }
    if (norm) {
      seenPhoneKeys.add(norm);
    }

    const match = matchContactByPhone(phone, params.bizFlowPeople);
    const displayName = c.name.trim() || phone || "Unnamed Contact";

    result.push({
      key: `ph-${c.id || i}-${norm || phone}`,
      name: displayName,
      phone,
      normalizedPhone: norm,
      matchedPersonId: match.kind === "exact" ? match.matches[0].id : null,
      source: "phone",
    });
  }

  // 3. Sort alphabetically by display name (unnamed / number-only entries last)
  result.sort((a, b) => {
    const aIsNumOnly = a.name === a.phone || a.name === "Unnamed Contact";
    const bIsNumOnly = b.name === b.phone || b.name === "Unnamed Contact";
    if (aIsNumOnly !== bIsNumOnly) return aIsNumOnly ? 1 : -1;
    const cmp = a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    if (cmp !== 0) return cmp;
    return a.phone.localeCompare(b.phone);
  });

  return result;
}
