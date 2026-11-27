import { z } from "zod";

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
  "other",
] as const;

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

const optionalTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .or(z.literal(""))
    .transform((v) => (v && v.length > 0 ? v : null));

const optionalPositiveMoney = z
  .union([z.number(), z.string()])
  .optional()
  .transform((v) => {
    if (v === undefined || v === null || v === "") return null;
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : NaN;
  })
  .refine((v) => v === null || (Number.isFinite(v) && v >= 0), {
    message: "Amount must be zero or positive.",
  });

export const personWorkspaceAssociationInputSchema = z.object({
  workspaceId: z.string().uuid("Select a valid company or Personal workspace."),
  roles: z.array(z.enum(PERSON_ROLES)).default([]),
  companyNotes: optionalTrimmed(2000),
  tags: z.array(z.string().trim().min(1).max(40)).optional().default([]),
  isActive: z.boolean().optional().default(true),
});

export const personCreateSchema = z.object({
  workspaceId: z.string().uuid("Select a valid company or Personal workspace."),
  fullName: z
    .string()
    .trim()
    .min(2, "Full name must be at least 2 characters.")
    .max(120, "Full name is too long."),
  countryCode: z
    .string()
    .trim()
    .min(1)
    .max(8)
    .optional()
    .default("+91"),
  mobile: optionalTrimmed(30),
  alternatePhone: optionalTrimmed(30),
  email: z
    .string()
    .trim()
    .email("Enter a valid email address.")
    .optional()
    .or(z.literal(""))
    .transform((v) => (v && v.length > 0 ? v : null)),
  roles: z.array(z.enum(PERSON_ROLES)).default([]),
  address: optionalTrimmed(400),
  city: optionalTrimmed(80),
  notes: optionalTrimmed(2000),
  generalNotes: optionalTrimmed(2000),
  businessName: optionalTrimmed(160),
  gstin: z
    .string()
    .trim()
    .max(20)
    .optional()
    .or(z.literal(""))
    .transform((v) => (v && v.length > 0 ? v.toUpperCase() : null))
    .refine(
      (v) => v === null || /^[0-9A-Z]{15}$/.test(v),
      "GSTIN must be a valid 15-character alphanumeric code.",
    ),
  tags: z.array(z.string().trim().min(1).max(40)).optional().default([]),
  associations: z.array(personWorkspaceAssociationInputSchema).optional(),
  confirmDifferentPerson: z.boolean().optional().default(false),
});

export const personUpdateSchema = personCreateSchema.extend({
  personId: z.string().uuid("Invalid person ID."),
});

export const personWorkspaceLinkSchema = personWorkspaceAssociationInputSchema.extend({
  personId: z.string().uuid("Invalid person ID."),
});

export const upiAccountSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace."),
  personId: z.string().uuid("Invalid person."),
  upiId: z
    .string()
    .trim()
    .min(3, "Enter a valid UPI ID.")
    .max(120)
    .refine((v) => v.includes("@"), "UPI ID must include '@' (e.g. name@bank)."),
  displayName: optionalTrimmed(120),
  label: optionalTrimmed(60),
  isDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
});

export const upiAccountUpdateSchema = upiAccountSchema.extend({
  upiAccountId: z.string().uuid("Invalid UPI account ID."),
});

export const transactionCreateSchema = z
  .object({
    workspaceId: z
      .string()
      .uuid("Choose a company or Personal workspace before recording."),
    direction: z.enum(["in", "out"]),
    amount: z.coerce
      .number()
      .positive("Amount must be greater than ₹0.")
      .max(1_000_000_000, "Amount exceeds supported maximum."),
    transactionDate: z
      .string()
      .trim()
      .refine((v) => !Number.isNaN(Date.parse(v)), "Enter a valid date."),
    purpose: z
      .string()
      .trim()
      .min(2, "Purpose is required.")
      .max(200, "Purpose must be 200 characters or fewer."),
    category: z.string().trim().min(1).max(80).default("General"),
    paymentMethod: z.enum(PAYMENT_METHODS).default("upi"),
    referenceNumber: optionalTrimmed(120),
    status: z.enum(PAYMENT_STATUSES).default("recorded"),
    notes: optionalTrimmed(2000),
    personId: z
      .string()
      .uuid()
      .optional()
      .or(z.literal(""))
      .transform((v) => (v && v.length > 0 ? v : null)),
    newPersonName: optionalTrimmed(120),
    newPersonMobile: optionalTrimmed(30),
    newPersonRole: z.enum(PERSON_ROLES).optional().default("other"),
    projectId: z
      .string()
      .uuid()
      .optional()
      .or(z.literal(""))
      .transform((v) => (v && v.length > 0 ? v : null)),
    obligationId: z
      .string()
      .uuid()
      .optional()
      .or(z.literal(""))
      .transform((v) => (v && v.length > 0 ? v : null)),
  })
  .refine((d) => !(d.personId && d.newPersonName), {
    message: "Choose either an existing person or enter a new person name.",
  });

export const transactionUpdateSchema = z.object({
  transactionId: z.string().uuid("Invalid transaction ID."),
  workspaceId: z.string().uuid("Invalid workspace ID."),
  purpose: z.string().trim().min(2).max(200),
  category: z.string().trim().min(1).max(80),
  paymentMethod: z.enum(PAYMENT_METHODS),
  referenceNumber: optionalTrimmed(120),
  status: z.enum(PAYMENT_STATUSES),
  notes: optionalTrimmed(2000),
  transactionDate: z
    .string()
    .trim()
    .refine((v) => !Number.isNaN(Date.parse(v)), "Enter a valid date."),
});

export const obligationCreateSchema = z.object({
  workspaceId: z.string().uuid("Select a company or Personal workspace."),
  direction: z.enum(["receivable", "payable"]),
  title: z.string().trim().min(2, "Title is required.").max(160),
  expectedAmount: z.coerce
    .number()
    .positive("Expected amount must be greater than zero.")
    .max(1_000_000_000),
  dueDate: optionalTrimmed(30),
  personId: z
    .string()
    .uuid()
    .optional()
    .or(z.literal(""))
    .transform((v) => (v && v.length > 0 ? v : null)),
  projectId: z
    .string()
    .uuid()
    .optional()
    .or(z.literal(""))
    .transform((v) => (v && v.length > 0 ? v : null)),
  notes: optionalTrimmed(2000),
});

export const leadCreateSchema = z.object({
  workspaceId: z.string().uuid("Select a target company or workspace."),
  leadName: z.string().trim().min(2, "Lead name is required.").max(120),
  mobile: optionalTrimmed(30),
  email: z
    .string()
    .trim()
    .email("Enter a valid email.")
    .optional()
    .or(z.literal(""))
    .transform((v) => (v && v.length > 0 ? v : null)),
  source: z.enum(LEAD_SOURCES).default("phone"),
  interest: optionalTrimmed(160),
  requirements: optionalTrimmed(2000),
  location: optionalTrimmed(160),
  budget: optionalPositiveMoney,
  expectedValue: optionalPositiveMoney,
  priority: z.enum(LEAD_PRIORITIES).default("warm"),
  stage: z.enum(LEAD_STAGES).default("new"),
  nextFollowUpAt: optionalTrimmed(40),
  notes: optionalTrimmed(2000),
});

export const leadActivitySchema = z.object({
  workspaceId: z.string().uuid(),
  leadId: z.string().uuid(),
  activityType: z.enum([
    "note",
    "call",
    "meeting",
    "follow_up",
    "status_change",
    "quotation",
  ]),
  summary: z.string().trim().min(2, "Activity summary is required.").max(1000),
});

export const taskCreateSchema = z.object({
  workspaceId: z.string().uuid("Select a target workspace."),
  title: z.string().trim().min(2, "Task title is required.").max(200),
  description: optionalTrimmed(2000),
  dueAt: optionalTrimmed(40),
  priority: z.enum(TASK_PRIORITIES).default("medium"),
  status: z.enum(TASK_STATUSES).default("pending"),
  personId: z
    .string()
    .uuid()
    .optional()
    .or(z.literal(""))
    .transform((v) => (v && v.length > 0 ? v : null)),
  leadId: z
    .string()
    .uuid()
    .optional()
    .or(z.literal(""))
    .transform((v) => (v && v.length > 0 ? v : null)),
  projectId: z
    .string()
    .uuid()
    .optional()
    .or(z.literal(""))
    .transform((v) => (v && v.length > 0 ? v : null)),
});

export const projectCreateSchema = z.object({
  workspaceId: z.string().uuid("Select a company or workspace."),
  name: z.string().trim().min(2, "Project name is required.").max(140),
  location: optionalTrimmed(160),
  description: optionalTrimmed(2000),
  status: z.enum(PROJECT_STATUSES).default("active"),
  startDate: optionalTrimmed(30),
  expectedCompletionDate: optionalTrimmed(30),
  budget: optionalPositiveMoney,
});

export const noteCreateSchema = z.object({
  workspaceId: z.string().uuid("Select a target workspace."),
  title: optionalTrimmed(160),
  content: z.string().trim().min(1, "Note content cannot be empty.").max(5000),
  personId: z
    .string()
    .uuid()
    .optional()
    .or(z.literal(""))
    .transform((v) => (v && v.length > 0 ? v : null)),
  leadId: z
    .string()
    .uuid()
    .optional()
    .or(z.literal(""))
    .transform((v) => (v && v.length > 0 ? v : null)),
  projectId: z
    .string()
    .uuid()
    .optional()
    .or(z.literal(""))
    .transform((v) => (v && v.length > 0 ? v : null)),
});

export const noteUpdateSchema = noteCreateSchema.extend({
  noteId: z.string().uuid("Invalid note ID."),
});

export const documentUploadRequestSchema = z.object({
  workspaceId: z.string().uuid(),
  category: z.enum(DOCUMENT_CATEGORIES),
  title: z.string().trim().min(2).max(160),
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(3).max(120),
  fileSizeBytes: z.number().int().positive().max(15 * 1024 * 1024),
  personId: z.string().uuid().nullable().optional(),
  transactionId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
});

export const documentMetadataCreateSchema = documentUploadRequestSchema.extend({
  r2ObjectKey: z
    .string()
    .trim()
    .min(8, "Invalid storage key.")
    .max(500)
    .refine(
      (k) => !k.includes(".."),
      "Storage key contains invalid path segments.",
    ),
});

