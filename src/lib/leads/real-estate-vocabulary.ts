/**
 * Custom Real Estate Vocabulary Dictionary for Dibrugarh & Upper Assam.
 * Normalizes spoken aliases into approved canonical spellings while preserving
 * the original verbatim transcript untouched.
 */

export interface VocabularyEntry {
  canonical: string;
  aliases: string[];
}

export const APPROVED_LOCATIONS: VocabularyEntry[] = [
  {
    canonical: "Bongal Gaon",
    aliases: ["Bongal Gaon", "Bongaigaon", "Bangal Gaon", "Bongalgaon"],
  },
  {
    canonical: "Khanikar",
    aliases: ["Khanikar", "Khonikar", "Khanikaar"],
  },
  {
    canonical: "Godapani Overbridge",
    aliases: ["Godapani Overbridge", "Godapani Bridge"],
  },
  {
    canonical: "Godapani",
    aliases: ["Godapani"],
  },
  {
    canonical: "Milan Nagar",
    aliases: ["Milan Nagar", "Milanagar"],
  },
  {
    canonical: "Borboruah",
    aliases: ["Borboruah", "Borborua"],
  },
  {
    canonical: "Amulapatty",
    aliases: ["Amulapatty"],
  },
  {
    canonical: "Chabua",
    aliases: ["Chabua", "Chabua Main Town"],
  },
  {
    canonical: "Dibrugarh University",
    aliases: ["Dibrugarh University", "D.U."],
  },
  {
    canonical: "Tinsukia Bypass",
    aliases: ["Tinsukia Bypass", "Tinsukia By-pass"],
  },
  {
    canonical: "Tinsukia Nokhrai",
    aliases: ["Tinsukia Nokhrai", "Nokhrai"],
  },
  {
    canonical: "Jorhat Baligaon",
    aliases: ["Jorhat Baligaon", "Baligaon"],
  },
  {
    canonical: "Lahowal",
    aliases: ["Lahowal"],
  },
  {
    canonical: "Mancotta",
    aliases: ["Mancotta"],
  },
  {
    canonical: "Hatimora",
    aliases: ["Hatimora"],
  },
];

export const APPROVED_LANDMARKS: string[] = [
  "Godapani Overbridge",
  "Khanikar Stadium",
  "Tinsukia Court",
  "Pramod Resort",
  "Indira Gandhi Open University",
  "Punjab National Bank",
];

export const LANDMARK_SET = new Set(
  APPROVED_LANDMARKS.map((l) => l.toLowerCase()),
);

export const APPROVED_LEGAL_TERMS: VocabularyEntry[] = [
  {
    canonical: "Miyadi Patta",
    aliases: ["Miyadi Patta", "Myadi Patta"],
  },
  {
    canonical: "Annual Patta",
    aliases: ["Annual Patta"],
  },
  {
    canonical: "Periodic Patta",
    aliases: ["Periodic Patta"],
  },
  {
    canonical: "Mutation",
    aliases: ["Mutation"],
  },
  {
    canonical: "Patta Transfer",
    aliases: ["Patta Transfer"],
  },
  {
    canonical: "Land Registration",
    aliases: ["Land Registration"],
  },
  {
    canonical: "Clear Documents",
    aliases: ["Clear Documents"],
  },
];

export const MEASUREMENT_AND_PRICING_TERMS: string[] = [
  "Bigha",
  "Katha",
  "Lessa",
  "Half Katha",
  "One Katha",
  "Two Katha",
  "Per Katha",
  "Price per Bigha",
  "Negotiable",
  "Advance",
  "Token Money",
  "Booking Amount",
];

export const REAL_ESTATE_TERMS: string[] = [
  "Residential Plot",
  "Commercial Plot",
  "Plotting Project",
  "Flat",
  "Apartment",
  "Land Development",
  "Site Visit",
  "Office Visit",
  "Road Access",
  "Boundary",
  "Frontage",
  "Registry",
  "Ready Possession",
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchEntryInText(text: string, entry: VocabularyEntry): boolean {
  const sortedAliases = [...entry.aliases].sort((a, b) => b.length - a.length);
  for (const alias of sortedAliases) {
    const pattern = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegex(alias)}($|[^\\p{L}\\p{N}])`, "iu");
    if (pattern.test(text)) {
      return true;
    }
  }
  return false;
}

/**
 * Matches a single raw location string to an approved canonical location using exact
 * case-insensitive alias matching. Returns null if ambiguous (multiple distinct
 * non-overlapping canonical matches) or unrecognized.
 */
export function normalizeSingleLocationAlias(raw: string): {
  canonical: string | null;
  ambiguous: boolean;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { canonical: null, ambiguous: false };

  // 1. Exact full-string match against any alias or canonical name
  const lower = trimmed.toLowerCase();
  for (const entry of APPROVED_LOCATIONS) {
    if (
      entry.canonical.toLowerCase() === lower ||
      entry.aliases.some((a) => a.toLowerCase() === lower)
    ) {
      return { canonical: entry.canonical, ambiguous: false };
    }
  }

  // 2. Phrase boundary match inside a longer phrase (prefer longer canonicals like "Godapani Overbridge" over "Godapani")
  const hits: string[] = [];
  for (const entry of APPROVED_LOCATIONS) {
    if (matchEntryInText(trimmed, entry)) {
      // Skip "Godapani" if "Godapani Overbridge" already matched
      if (
        entry.canonical === "Godapani" &&
        hits.includes("Godapani Overbridge")
      ) {
        continue;
      }
      hits.push(entry.canonical);
    }
  }

  if (hits.length === 1) {
    return { canonical: hits[0], ambiguous: false };
  }
  if (hits.length > 1) {
    return { canonical: null, ambiguous: true };
  }
  return { canonical: null, ambiguous: false };
}

/**
 * Extracts and normalizes all approved locations from raw extracted locations
 * and/or the spoken transcript. Landmarks that are not residential localities
 * (e.g. "Khanikar Stadium", "Tinsukia Court") are excluded from residential
 * locations unless also matched as a locality.
 */
export function extractCanonicalLocations(params: {
  rawLocations?: (string | null | undefined)[];
  rawLocationString?: string | null;
  transcript?: string | null;
}): {
  locations: string[];
  landmarks: string[];
  hadAmbiguity: boolean;
} {
  const locationSet = new Set<string>();
  const landmarkSet = new Set<string>();
  let hadAmbiguity = false;

  const candidates: string[] = [];
  for (const item of params.rawLocations ?? []) {
    if (item && item.trim()) candidates.push(item.trim());
  }
  if (candidates.length === 0 && params.rawLocationString && params.rawLocationString.trim()) {
    for (const part of params.rawLocationString.split(/[,;/|]|\b(?:or|and)\b/i)) {
      const cleaned = part.replace(/^(?:and|or)\s+/i, "").trim();
      if (cleaned) candidates.push(cleaned);
    }
  }

  for (const cand of candidates) {
    // Check if candidate is strictly a landmark (not a residential locality)
    const landmarkHit = APPROVED_LANDMARKS.find(
      (lm) => lm.toLowerCase() === cand.toLowerCase(),
    );
    if (landmarkHit) {
      landmarkSet.add(landmarkHit);
      // Do not automatically classify landmarks as residential localities
      continue;
    }

    const res = normalizeSingleLocationAlias(cand);
    if (res.canonical) {
      if (res.canonical === "Godapani Overbridge") {
        landmarkSet.add("Godapani Overbridge");
      } else {
        locationSet.add(res.canonical);
      }
    } else if (res.ambiguous) {
      hadAmbiguity = true;
    } else {
      // Preserve non-dictionary spoken locality as-is if it wasn't an alias mismatch
      locationSet.add(cand);
    }
  }

  // Also scan transcript for approved aliases & landmarks
  const transcript = params.transcript?.trim() ?? "";
  if (transcript) {
    for (const lm of APPROVED_LANDMARKS) {
      const pattern = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegex(lm)}($|[^\\p{L}\\p{N}])`, "iu");
      if (pattern.test(transcript)) {
        landmarkSet.add(lm);
      }
    }

    for (const entry of APPROVED_LOCATIONS) {
      if (matchEntryInText(transcript, entry)) {
        if (entry.canonical === "Godapani Overbridge") {
          landmarkSet.add("Godapani Overbridge");
          continue;
        }
        if (
          entry.canonical === "Godapani" &&
          landmarkSet.has("Godapani Overbridge") &&
          !/godapani(?!\s*(overbridge|bridge))/iu.test(transcript)
        ) {
          continue;
        }
        // Avoid adding "Khanikar" solely from "Khanikar Stadium" unless "Khanikar" appears separately
        if (
          entry.canonical === "Khanikar" &&
          landmarkSet.has("Khanikar Stadium") &&
          !/(khanikar|khonikar|khanikaar)(?!\s*stadium)/iu.test(transcript)
        ) {
          continue;
        }
        locationSet.add(entry.canonical);
      }
    }
  }

  return {
    locations: Array.from(locationSet),
    landmarks: Array.from(landmarkSet),
    hadAmbiguity,
  };
}

const PROPERTY_TYPE_TERMS = new Set([
  "land",
  "residential land",
  "residential plot",
  "commercial plot",
  "plotting project",
  "flat",
  "apartment",
]);

export function isPropertyTypeTerm(value: string | null | undefined): boolean {
  if (!value) return false;
  return PROPERTY_TYPE_TERMS.has(value.trim().toLowerCase());
}

export function extractCanonicalLegalTerms(params: {
  rawLandType?: string | null;
  rawTerms?: string[];
  transcript?: string | null;
}): {
  landType: string | null;
  legalTerms: string[];
} {
  const terms = new Set<string>();
  const safeRawLandType = isPropertyTypeTerm(params.rawLandType)
    ? ""
    : (params.rawLandType ?? "");
  const combined = [
    safeRawLandType,
    ...(params.rawTerms ?? []),
    params.transcript ?? "",
  ].join(" | ");

  for (const entry of APPROVED_LEGAL_TERMS) {
    if (matchEntryInText(combined, entry)) {
      terms.add(entry.canonical);
    }
  }

  const pattaPriority = ["Miyadi Patta", "Annual Patta", "Periodic Patta"];
  const rawTrimmed = safeRawLandType.trim();
  const approvedRawMatch = APPROVED_LEGAL_TERMS.find(
    (e) =>
      e.canonical.toLowerCase() === rawTrimmed.toLowerCase() ||
      e.aliases.some((a) => a.toLowerCase() === rawTrimmed.toLowerCase()),
  )?.canonical;

  const landType =
    pattaPriority.find((p) => terms.has(p)) ?? approvedRawMatch ?? null;

  return {
    landType,
    legalTerms: Array.from(terms),
  };
}

/**
 * Verifies whether a canonical or spoken locality is genuinely supported by the
 * verbatim transcript (matching either the canonical spelling or one of its
 * approved aliases). Prevents hallucinated fuzzy matches like "Borgaw" -> "Bongal Gaon".
 */
export function isLocationSupportedByTranscript(
  location: string,
  transcript: string,
): boolean {
  const trimmedLoc = location.trim();
  const trimmedTranscript = transcript.trim();
  if (!trimmedLoc || !trimmedTranscript) return true;

  const entry = APPROVED_LOCATIONS.find(
    (e) => e.canonical.toLowerCase() === trimmedLoc.toLowerCase(),
  );
  if (entry) {
    return matchEntryInText(trimmedTranscript, entry);
  }

  const pattern = new RegExp(
    `(^|[^\\p{L}\\p{N}])${escapeRegex(trimmedLoc)}($|[^\\p{L}\\p{N}])`,
    "iu",
  );
  return pattern.test(trimmedTranscript);
}

export function buildVocabularyPromptSection(): string {
  const locLines = APPROVED_LOCATIONS.map(
    (l) => `- ${l.canonical} (spoken variants: ${l.aliases.join(", ")})`,
  ).join("\n");
  const legalLines = APPROVED_LEGAL_TERMS.map(
    (l) => `- ${l.canonical} (variants: ${l.aliases.join(", ")})`,
  ).join("\n");

  return [
    "CUSTOM REAL ESTATE VOCABULARY (DIBRUGARH & UPPER ASSAM):",
    "Normalize recognized spoken variants to these exact canonical spellings in structured fields (while preserving the verbatim spoken words in `transcript`):",
    locLines,
    `Landmarks (classify in \`landmarks_mentioned\`, NOT automatically as residential localities): ${APPROVED_LANDMARKS.join(", ")}`,
    "Land Ownership & Legal Terms:",
    legalLines,
    `Land Measurement & Pricing Terms: ${MEASUREMENT_AND_PRICING_TERMS.join(", ")}`,
    `Real Estate Terminology: ${REAL_ESTATE_TERMS.join(", ")}`,
  ].join("\n");
}

