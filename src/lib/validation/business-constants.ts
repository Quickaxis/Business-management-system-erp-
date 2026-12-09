export const PERSON_ROLES = [
  "customer",
  "vendor",
  "contractor",
  "employee",
  "supplier",
  "property_owner",
  "broker",
  "labour",
  "business_partner",
  "friend",
  "other",
] as const;

export const PERSON_ROLE_LABELS: Record<(typeof PERSON_ROLES)[number], string> = {
  customer: "Customer",
  vendor: "Vendor",
  contractor: "Contractor",
  employee: "Employee",
  supplier: "Supplier",
  property_owner: "Property Owner",
  broker: "Broker",
  labour: "Labour",
  business_partner: "Business Partner",
  friend: "Friend",
  other: "Other",
};

/**
 * Internal fallback tags used only if a pre-008 database rejects empty roles or 'friend'.
 */
export const ROLE_FRIEND_FALLBACK_TAG = "role:friend";
export const ROLE_NONE_FALLBACK_TAG = "role:none";

export const PAYMENT_METHODS = [
  "upi",
  "bank_transfer",
  "cash",
  "cheque",
  "card",
  "other",
] as const;

export const PAYMENT_STATUSES = [
  "pending",
  "initiated",
  "recorded",
  "proof_attached",
  "reconciled",
  "cancelled",
] as const;

export const MONEY_OUT_CATEGORY_GROUPS = [
  {
    group: "Operations & Suppliers",
    items: [
      "Vendor Payment",
      "Contractor / Labour",
      "Materials & Supplies",
      "Equipment & Maintenance",
    ],
  },
  {
    group: "Team & Overheads",
    items: [
      "Salary / Payroll",
      "Rent & Utilities",
      "Office & Admin",
      "Fuel & Travel",
      "Marketing",
    ],
  },
  {
    group: "Finance & Other",
    items: [
      "Advance / Loan Given",
      "Taxes & Compliance",
      "Personal Expense",
      "Other",
    ],
  },
] as const;

export const MONEY_IN_CATEGORY_GROUPS = [
  {
    group: "Sales & Projects",
    items: [
      "Customer Payment",
      "Project Milestone",
      "Advance Received",
      "Commission / Brokerage",
    ],
  },
  {
    group: "Other Receipts",
    items: [
      "Rent / Lease Income",
      "Refund Received",
      "Loan / Capital Inflow",
      "Personal Income",
      "Other",
    ],
  },
] as const;

export const LEAD_STAGES = [
  "new",
  "contacted",
  "follow_up",
  "qualified",
  "negotiation",
  "converted",
  "lost",
] as const;

export const LEAD_SOURCES = [
  "phone",
  "whatsapp",
  "instagram",
  "facebook",
  "website",
  "referral",
  "walk_in",
  "other",
] as const;

export const LEAD_PRIORITIES = ["hot", "warm", "cold"] as const;
export const TASK_PRIORITIES = ["high", "medium", "low"] as const;
export const TASK_STATUSES = ["pending", "in_progress", "completed"] as const;
export const PROJECT_STATUSES = [
  "planning",
  "active",
  "on_hold",
  "completed",
  "cancelled",
] as const;

export const DOCUMENT_CATEGORIES = [
  "bills",
  "invoices",
  "payment_proofs",
  "contracts",
  "agreements",
  "receipts",
  "property_documents",
  "gst_documents",
  "project_photos",
  "audio_notes",
  "other",
] as const;

export const PROPERTY_TYPES = [
  "land",
  "plot",
  "residential",
  "commercial",
  "agricultural",
  "mixed_use",
  "other",
] as const;

export const PROPERTY_STATUSES = [
  "prospect",
  "acquired",
  "developing",
  "ready_for_sale",
  "partially_sold",
  "sold",
  "active",
  "on_hold",
  "archived",
] as const;

export const PROPERTY_AREA_UNITS = [
  "sqft",
  "sqm",
  "sqyd",
  "katha",
  "bigha",
  "lecha",
  "acre",
  "hectare",
  "decimal",
  "other",
] as const;

export const PROPERTY_EXPENSE_CATEGORIES = [
  "Land Acquisition",
  "Registration & Legal",
  "Brokerage",
  "Land Development",
  "Infrastructure",
  "Construction",
  "Government Charges",
  "Marketing & Sales",
  "Maintenance",
  "Other",
] as const;

export const PROPERTY_INCOME_CATEGORIES = [
  "Land Sale",
  "Plot Booking",
  "Advance",
  "Instalment",
  "Final Settlement",
  "Other Property Income",
  "Refunds and reversals",
] as const;

export const DOCUMENT_SECTIONS = [
  "personal",
  "customer",
  "lead",
  "project",
  "property",
  "company",
  "financial_proof",
  "unsorted",
] as const;

export interface StoredWorkspaceCategory {
  id: string;
  name: string;
  direction: "in" | "out";
  archived: boolean;
  createdAt: string;
}

/**
 * Normalizes phone numbers for duplicate detection within a workspace.
 */
export function normalizeMobileNumber(raw?: string | null): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D+/g, "");
  if (!digits) return null;
  if (digits.length === 12 && digits.startsWith("91")) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    return digits.slice(1);
  }
  return digits;
}

/**
 * Extracts per-workspace custom Money In / Money Out categories from workspace_settings.settings JSONB.
 */
export function parseCustomCategoriesFromSettings(
  workspaceId: string,
  settings: unknown,
): {
  id: string;
  workspaceId: string;
  name: string;
  direction: "in" | "out";
  archived: boolean;
  createdAt: string;
}[] {
  if (!settings || typeof settings !== "object") return [];
  const raw = (settings as { transactionCategories?: unknown }).transactionCategories;
  if (!Array.isArray(raw)) return [];

  const result: {
    id: string;
    workspaceId: string;
    name: string;
    direction: "in" | "out";
    archived: boolean;
    createdAt: string;
  }[] = [];

  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Partial<StoredWorkspaceCategory>;
    if (
      typeof obj.id !== "string" ||
      !obj.id.trim() ||
      typeof obj.name !== "string" ||
      !obj.name.trim() ||
      (obj.direction !== "in" && obj.direction !== "out")
    ) {
      continue;
    }
    result.push({
      id: obj.id,
      workspaceId,
      name: obj.name.trim(),
      direction: obj.direction,
      archived: Boolean(obj.archived),
      createdAt:
        typeof obj.createdAt === "string" && obj.createdAt
          ? obj.createdAt
          : new Date(0).toISOString(),
    });
  }

  return result;
}

/**
 * Restores zero-role or 'friend' selections if persisted via fallback tags before SQL migration 008,
 * and filters internal fallback tags from display tag lists.
 */
export function decodeRolesAndTags(
  rawRoles: readonly string[] | null | undefined,
  rawTags: readonly string[] | null | undefined,
): {
  roles: (typeof PERSON_ROLES)[number][];
  tags: string[];
} {
  const tags = (rawTags ?? []).filter(
    (t) => t !== ROLE_FRIEND_FALLBACK_TAG && t !== ROLE_NONE_FALLBACK_TAG,
  );
  const hasFriendTag = (rawTags ?? []).includes(ROLE_FRIEND_FALLBACK_TAG);
  const hasNoneTag = (rawTags ?? []).includes(ROLE_NONE_FALLBACK_TAG);
  const validRoleSet = new Set<string>(PERSON_ROLES);
  const roleSet = new Set<(typeof PERSON_ROLES)[number]>();

  for (const r of rawRoles ?? []) {
    if (validRoleSet.has(r)) {
      roleSet.add(r as (typeof PERSON_ROLES)[number]);
    }
  }
  if (hasNoneTag && !hasFriendTag) {
    roleSet.delete("other");
  }
  if (hasFriendTag) {
    roleSet.add("friend");
    if (roleSet.size > 1 && roleSet.has("other")) {
      roleSet.delete("other");
    }
  }

  return {
    roles: Array.from(roleSet),
    tags,
  };
}

export interface StoredVoucherBranding {
  legalOrDisplayName?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  gstin?: string | null;
  signatoryName?: string | null;
  logoDataUrl?: string | null;
}

/**
 * Extracts per-workspace voucher identity branding from workspace_settings.settings JSONB.
 */
export function parseVoucherBrandingFromSettings(
  workspaceId: string,
  settings: unknown,
): {
  workspaceId: string;
  legalOrDisplayName: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  gstin: string | null;
  signatoryName: string | null;
  logoDataUrl: string | null;
} {
  const empty = {
    workspaceId,
    legalOrDisplayName: null,
    address: null,
    phone: null,
    email: null,
    website: null,
    gstin: null,
    signatoryName: null,
    logoDataUrl: null,
  };
  if (!settings || typeof settings !== "object") return empty;
  const raw = (settings as { voucherBranding?: unknown }).voucherBranding;
  if (!raw || typeof raw !== "object") return empty;

  const obj = raw as StoredVoucherBranding;
  const strOrNull = (val: unknown, max: number): string | null => {
    if (typeof val !== "string") return null;
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed.slice(0, max) : null;
  };

  const rawLogo = typeof obj.logoDataUrl === "string" ? obj.logoDataUrl.trim() : "";
  const logoDataUrl =
    /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(rawLogo) &&
    rawLogo.length <= 550_000
      ? rawLogo
      : null;

  return {
    workspaceId,
    legalOrDisplayName: strOrNull(obj.legalOrDisplayName, 140),
    address: strOrNull(obj.address, 400),
    phone: strOrNull(obj.phone, 40),
    email: strOrNull(obj.email, 160),
    website: strOrNull(obj.website, 200),
    gstin: strOrNull(obj.gstin, 20),
    signatoryName: strOrNull(obj.signatoryName, 120),
    logoDataUrl,
  };
}

