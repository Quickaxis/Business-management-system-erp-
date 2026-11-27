import { z } from "zod";
import {
  DOCUMENT_CATEGORIES,
  LEAD_PRIORITIES,
  LEAD_SOURCES,
  LEAD_STAGES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  PERSON_ROLES,
  PROJECT_STATUSES,
  TASK_PRIORITIES,
  TASK_STATUSES,
} from "./business-constants.ts";

export {
  decodeRolesAndTags,
  DOCUMENT_CATEGORIES,
  LEAD_PRIORITIES,
  LEAD_SOURCES,
  LEAD_STAGES,
  MONEY_IN_CATEGORY_GROUPS,
  MONEY_OUT_CATEGORY_GROUPS,
  normalizeMobileNumber,
  parseCustomCategoriesFromSettings,
  parseVoucherBrandingFromSettings,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  PERSON_ROLE_LABELS,
  PERSON_ROLES,
  PROJECT_STATUSES,
  ROLE_FRIEND_FALLBACK_TAG,
  ROLE_NONE_FALLBACK_TAG,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type StoredWorkspaceCategory,
} from "./business-constants.ts";

const optionalTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v && v.length > 0 ? v : null));

const optionalEmail = (message: string) =>
  z
    .union([z.string().trim().email(message), z.literal("")])
    .nullish()
    .transform((v) => (v && v.length > 0 ? v : null));

const optionalUuid = (message?: string) =>
  z
    .union([
      message ? z.string().uuid(message) : z.string().uuid(),
      z.literal(""),
    ])
    .nullish()
    .transform((v) => (v && v.length > 0 ? v : null));

const optionalPositiveMoney = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((v) => {
    if (v === undefined || v === null || v === "") return null;
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : NaN;
  })
  .refine((v) => v === null || (Number.isFinite(v) && v >= 0), {
    message: "Amount must be zero or positive.",
  });

/**
 * Formats Zod validation issues into clear, field-specific user messages.
 */
export function formatZodError(
  error: z.ZodError,
  fallback = "Please check the highlighted fields and try again.",
): string {
  const first = error.issues[0];
  if (!first) return fallback;
  const field = first.path.length > 0 ? String(first.path[0]) : "";
  if (first.message && !/^invalid input/i.test(first.message)) {
    return first.message;
  }
  if (field) {
    const label = field
      .replace(/([A-Z])/g, " $1")
      .replace(/^./, (c) => c.toUpperCase());
    return `${label}: please provide a valid value.`;
  }
  return fallback;
}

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
  email: optionalEmail("Enter a valid email address."),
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
    .nullish()
    .transform((v) => (v && v.length > 0 ? v.toUpperCase() : null))
    .refine(
      (v) => v === null || /^[0-9A-Z]{15}$/.test(v),
      "GSTIN must be a valid 15-character alphanumeric code.",
    ),
  tags: z.array(z.string().trim().min(1).max(40)).nullish().transform((v) => v ?? []),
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
    .refine((v) => v.includes("@"), "Enter a valid UPI ID including '@'."),
  displayName: optionalTrimmed(120),
  label: optionalTrimmed(60),
  isDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
  qrDocumentId: optionalUuid("Invalid QR document ID."),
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
    personId: optionalUuid("Select a valid contact."),
    newPersonName: optionalTrimmed(120),
    newPersonMobile: optionalTrimmed(30),
    newPersonRole: z
      .union([z.enum(PERSON_ROLES), z.literal("")])
      .nullish()
      .transform((v) => (v && v.length > 0 ? v : null)),
    projectId: optionalUuid("Select a valid project."),
    obligationId: optionalUuid("Select a valid payment obligation."),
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
  personId: optionalUuid(),
  projectId: optionalUuid(),
  notes: optionalTrimmed(2000),
});

export const leadCreateSchema = z.object({
  workspaceId: z.string().uuid("Select a target company or workspace."),
  leadName: z.string().trim().min(2, "Lead name is required.").max(120),
  mobile: optionalTrimmed(30),
  email: optionalEmail("Enter a valid email."),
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
  personId: optionalUuid(),
  leadId: optionalUuid(),
  projectId: optionalUuid(),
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
  personId: optionalUuid(),
  leadId: optionalUuid(),
  projectId: optionalUuid(),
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

export const workspaceCategoryCreateSchema = z.object({
  workspaceId: z.string().uuid("Select a valid company or Personal workspace."),
  direction: z.enum(["in", "out"]),
  name: z
    .string()
    .trim()
    .min(2, "Category name must be at least 2 characters.")
    .max(60, "Category name must be 60 characters or fewer."),
});

export const workspaceCategoryUpdateSchema = z.object({
  workspaceId: z.string().uuid("Select a valid workspace."),
  categoryId: z.string().trim().min(1, "Invalid category ID.").max(80),
  name: z
    .string()
    .trim()
    .min(2, "Category name must be at least 2 characters.")
    .max(60, "Category name must be 60 characters or fewer."),
});

export const workspaceCategoryArchiveSchema = z.object({
  workspaceId: z.string().uuid("Select a valid workspace."),
  categoryId: z.string().trim().min(1, "Invalid category ID.").max(80),
  archived: z.boolean(),
});

export const workspaceCategoryDeleteSchema = z.object({
  workspaceId: z.string().uuid("Select a valid workspace."),
  categoryId: z.string().trim().min(1, "Invalid category ID.").max(80),
});

export const workspaceVoucherBrandingSchema = z.object({
  workspaceId: z.string().uuid("Select a valid workspace."),
  legalOrDisplayName: optionalTrimmed(140),
  address: optionalTrimmed(400),
  phone: optionalTrimmed(40),
  email: optionalEmail("Enter a valid contact email."),
  gstin: z
    .string()
    .trim()
    .max(20)
    .nullish()
    .transform((v) => (v && v.length > 0 ? v.toUpperCase() : null))
    .refine(
      (v) => v === null || /^[0-9A-Z]{15}$/.test(v),
      "GSTIN must be a valid 15-character alphanumeric code.",
    ),
  logoDataUrl: z
    .string()
    .trim()
    .max(550_000, "Logo file is too large. Keep uploaded logo under 350 KB.")
    .nullish()
    .transform((v) => (v && v.length > 0 ? v : null))
    .refine(
      (v) =>
        v === null ||
        /^data:image\/(png|jpeg|jpg);base64,[A-Za-z0-9+/=]+$/.test(v),
      "Logo must be a valid PNG or JPEG image.",
    ),
});

