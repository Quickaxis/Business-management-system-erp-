import { z } from "zod";
import {
  DOCUMENT_CATEGORIES,
  DOCUMENT_SECTIONS,
  LEAD_PRIORITIES,
  LEAD_SOURCES,
  LEAD_STAGES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  PERSON_ROLES,
  PROJECT_STATUSES,
  PROPERTY_AREA_UNITS,
  PROPERTY_STATUSES,
  PROPERTY_TYPES,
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
    propertyId: optionalUuid("Select a valid property."),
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
  projectId: optionalUuid("Select a valid project."),
  propertyId: optionalUuid("Select a valid property."),
  transactionDate:
    z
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
  projectId: optionalUuid("Select a valid project."),
  propertyId: optionalUuid("Select a valid property."),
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
  customCategoryId: optionalTrimmed(80),
  sourceDocumentId: optionalUuid("Invalid source document ID."),
  title: z.string().trim().min(2).max(160),
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(3).max(120),
  fileSizeBytes: z.number().int().positive().max(50 * 1024 * 1024),
  personId: z.string().uuid().nullable().optional(),
  transactionId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  propertyId: z.string().uuid().nullable().optional(),
  leadId: z.string().uuid().nullable().optional(),
  projectFolderId: z.string().uuid().nullable().optional(),
  folderId: z.string().uuid().nullable().optional(),
  collectionId: z.string().uuid().nullable().optional(),
  docSection: z.enum(DOCUMENT_SECTIONS).nullable().optional(),
  isPersonalVault: z.boolean().optional(),
});

export const propertyCreateSchema = z.object({
  workspaceId: z.string().uuid("Select a company or workspace."),
  projectId: optionalUuid("Select a valid parent project."),
  name: z.string().trim().min(2, "Property name is required.").max(160),
  propertyType: z.enum(PROPERTY_TYPES).default("land"),
  status: z.enum(PROPERTY_STATUSES).default("active"),
  location: optionalTrimmed(240),
  address: optionalTrimmed(500),
  areaValue: z
    .union([z.coerce.number().nonnegative().max(1_000_000_000), z.literal("")])
    .nullish()
    .transform((v) => (typeof v === "number" && Number.isFinite(v) ? v : null)),
  areaUnit: z
    .union([z.enum(PROPERTY_AREA_UNITS), z.literal("")])
    .nullish()
    .transform((v) => (v && v.length > 0 ? v : null)),
  ownershipStatus: optionalTrimmed(120),
  acquisitionDate: optionalTrimmed(30),
  possessionDate: optionalTrimmed(30),
  notes: optionalTrimmed(4000),
});

export const propertyUpdateSchema = propertyCreateSchema.extend({
  propertyId: z.string().uuid("Invalid property ID."),
});

export const propertyBudgetUpsertSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID."),
  propertyId: z.string().uuid("Invalid property ID."),
  category: z.string().trim().min(1, "Category is required.").max(80),
  budgetAmount: z.coerce
    .number()
    .nonnegative("Budget must be ₹0 or more.")
    .max(1_000_000_000),
  notes: optionalTrimmed(1000),
});

export const projectFolderCreateSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID."),
  projectId: z.string().uuid("Invalid project ID."),
  name: z.string().trim().min(1, "Folder name is required.").max(100),
});

export const documentCollectionCreateSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID."),
  name: z.string().trim().min(1, "Collection name is required.").max(120),
  description: optionalTrimmed(500),
  icon: optionalTrimmed(40),
  color: optionalTrimmed(40),
  kind: z.enum(["vault", "collection"]).default("collection"),
  vaultType: z.enum(["personal", "company", "project", "other"]).nullable().optional(),
  parentScope: z
    .enum(["personal", "company", "project", "property", "audio", "payment_proof", "other"])
    .nullable()
    .optional(),
  category: optionalTrimmed(80),
});

export const documentCollectionUpdateSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID."),
  collectionId: z.string().uuid("Invalid collection ID."),
  name: z.string().trim().min(1, "Collection name is required.").max(120),
  description: optionalTrimmed(500),
});

export const documentFolderCreateSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID."),
  parentFolderId: z.string().uuid().nullable().optional(),
  scopeType: z.enum([
    "personal",
    "company",
    "project",
    "property",
    "audio",
    "payment_proof",
    "other",
    "collection",
  ]),
  projectId: z.string().uuid().nullable().optional(),
  propertyId: z.string().uuid().nullable().optional(),
  collectionId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1, "Folder name is required.").max(120),
});

export const documentFolderRenameSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID."),
  folderId: z.string().uuid("Invalid folder ID."),
  name: z.string().trim().min(1, "Folder name is required.").max(120),
});

export const documentFolderMoveSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID."),
  folderId: z.string().uuid("Invalid folder ID."),
  targetParentId: z.string().uuid().nullable(),
});

export const documentMoveToFolderSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID."),
  documentId: z.string().uuid("Invalid document ID."),
  targetFolderId: z.string().uuid().nullable(),
});

export const documentAssociationCreateSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID."),
  documentId: z.string().uuid("Invalid document ID."),
  contextType: z.enum([
    "personal",
    "customer",
    "lead",
    "project",
    "property",
    "company",
    "financial_proof",
  ]),
  personId: optionalUuid("Invalid customer ID."),
  leadId: optionalUuid("Invalid lead ID."),
  projectId: optionalUuid("Invalid project ID."),
  propertyId: optionalUuid("Invalid property ID."),
  transactionId: optionalUuid("Invalid transaction ID."),
  projectFolderId: optionalUuid("Invalid project folder ID."),
  docType: optionalTrimmed(60),
});

export const documentClassifySchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID."),
  documentId: z.string().uuid("Invalid document ID."),
  docSection: z.enum(DOCUMENT_SECTIONS),
  personId: optionalUuid("Invalid customer ID."),
  leadId: optionalUuid("Invalid lead ID."),
  projectId: optionalUuid("Invalid project ID."),
  propertyId: optionalUuid("Invalid property ID."),
  transactionId: optionalUuid("Invalid transaction ID."),
  projectFolderId: optionalUuid("Invalid project folder ID."),
  isPersonalVault: z.boolean().optional(),
});

export const documentMetadataCreateSchema = documentUploadRequestSchema.extend({
  r2ObjectKey: z
    .string()
    .trim()
    .min(16, "Invalid storage key.")
    .max(500)
    .refine(
      (k) =>
        !k.startsWith("/") &&
        !k.includes("\\") &&
        !k.includes("..") &&
        !k.includes("//") &&
        !/[\u0000-\u001f\u007f]/.test(k),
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
  website: optionalTrimmed(200),
  signatoryName: optionalTrimmed(120),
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
        /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(v),
      "Logo must be a valid PNG, JPG, or WebP image.",
    ),
});

export const recurringScheduleCreateSchema = z
  .object({
    workspaceId: z.string().uuid("Select a valid workspace."),
    direction: z.enum(["in", "out"]),
    title: z
      .string()
      .trim()
      .min(2, "Description/title is required.")
      .max(200, "Title must be 200 characters or fewer."),
    amount: z.coerce
      .number()
      .positive("Amount must be greater than ₹0.")
      .max(1_000_000_000, "Amount exceeds supported maximum."),
    category: z.string().trim().min(1, "Select a category.").max(80),
    paymentMethod: z.enum(PAYMENT_METHODS).default("upi"),
    personId: optionalUuid("Select a valid person."),
    projectId: optionalUuid("Select a valid project."),
    notes: optionalTrimmed(2000),
    frequency: z.enum(["daily", "weekly", "monthly", "quarterly", "yearly", "custom"]),
    customInterval: z.coerce.number().int().min(1).max(365).default(1),
    customUnit: z.enum(["days", "weeks", "months", "years"]).default("months"),
    executionMode: z.enum(["auto", "review"]).default("auto"),
    startDate: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid start date (YYYY-MM-DD)."),
    endDate: z
      .union([
        z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid end date (YYYY-MM-DD)."),
        z.literal(""),
      ])
      .nullish()
      .transform((v) => (v && v.length > 0 ? v : null)),
  })
  .refine(
    (d) => !d.endDate || d.endDate >= d.startDate,
    { message: "End date must be on or after the start date." },
  );

export const recurringScheduleUpdateSchema = recurringScheduleCreateSchema.extend({
  scheduleId: z.string().uuid("Invalid recurring schedule ID."),
});

export const recurringScheduleOperationSchema = z.object({
  scheduleId: z.string().uuid("Invalid recurring schedule ID."),
  workspaceId: z.string().uuid("Invalid workspace ID."),
});

export const REMINDER_ENTITY_TYPES = [
  "transaction",
  "payment_obligation",
  "recurring_schedule",
  "person",
  "lead",
  "project",
  "task",
] as const;

export const reminderCreateSchema = z
  .object({
    workspaceId: z.string().uuid("Select a valid company or Personal workspace."),
    title: z
      .string()
      .trim()
      .min(2, "Reminder title is required.")
      .max(200, "Reminder title must be 200 characters or fewer."),
    description: optionalTrimmed(2000),
    dueDate: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid reminder date (YYYY-MM-DD)."),
    dueTime: z
      .union([
        z
          .string()
          .trim()
          .regex(/^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/, "Enter a valid time (HH:MM)."),
        z.literal(""),
      ])
      .nullish()
      .transform((v) => (v && v.length > 0 ? v.slice(0, 5) : null)),
    priority: z.enum(["low", "medium", "high"]).default("medium"),
    entityType: z
      .union([z.enum(REMINDER_ENTITY_TYPES), z.literal("")])
      .nullish()
      .transform((v) => (v && v.length > 0 ? v : null)),
    entityId: optionalUuid("Select a valid linked record."),
  })
  .refine(
    (d) =>
      (d.entityType === null && d.entityId === null) ||
      (d.entityType !== null && d.entityId !== null),
    {
      message: "Both linked record type and record must be selected together.",
      path: ["entityId"],
    },
  );

export const reminderUpdateSchema = reminderCreateSchema.extend({
  reminderId: z.string().uuid("Invalid reminder ID."),
});

export const reminderStatusUpdateSchema = z.object({
  reminderId: z.string().uuid("Invalid reminder ID."),
  workspaceId: z.string().uuid("Invalid workspace ID."),
  status: z.enum(["pending", "completed", "dismissed"]),
});

export const notificationReadSchema = z.object({
  notificationId: z.string().uuid("Invalid notification ID."),
  isRead: z.boolean().default(true),
});

export const notificationDeleteSchema = z.object({
  notificationId: z.string().uuid("Invalid notification ID."),
});

export const notificationBulkReadSchema = z.object({
  workspaceIds: z
    .array(z.string().uuid("Invalid workspace ID."))
    .max(50)
    .optional(),
});

const budgetBaseSchema = z.object({
  workspaceId: z.string().uuid("Select a valid company or Personal workspace."),
  name: z
    .string()
    .trim()
    .min(2, "Budget name is required.")
    .max(160, "Budget name must be 160 characters or fewer."),
  budgetKind: z.enum(["expense_limit", "income_target"]).default("expense_limit"),
  scopeType: z.enum(["overall", "category", "project"]).default("overall"),
  amount: z.coerce
    .number()
    .positive("Budget amount must be greater than ₹0.")
    .max(1_000_000_000, "Budget amount exceeds supported maximum."),
  category: optionalTrimmed(80),
  projectId: optionalUuid("Select a valid project."),
  periodType: z.enum(["monthly", "quarterly", "yearly", "custom"]).default("monthly"),
  isRecurring: z.boolean().default(false),
  startDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid start date (YYYY-MM-DD)."),
  endDate: z
    .union([
      z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid end date (YYYY-MM-DD)."),
      z.literal(""),
    ])
    .nullish()
    .transform((v) => (v && v.length > 0 ? v : null)),
  alertThresholds: z
    .array(z.coerce.number().int().min(1).max(1000))
    .min(1)
    .max(10)
    .default([50, 75, 90, 100, 120]),
  notes: optionalTrimmed(2000),
});

function applyBudgetRefinements<T extends z.ZodTypeAny>(schema: T) {
  return schema
    .refine(
      (d: unknown) => {
        const obj = d as z.infer<typeof budgetBaseSchema>;
        return obj.scopeType !== "category" || Boolean(obj.category && obj.category.length > 0);
      },
      { message: "Select a category for category-specific budgets.", path: ["category"] },
    )
    .refine(
      (d: unknown) => {
        const obj = d as z.infer<typeof budgetBaseSchema>;
        return obj.scopeType !== "project" || Boolean(obj.projectId);
      },
      { message: "Select a project for project-specific budgets.", path: ["projectId"] },
    )
    .refine(
      (d: unknown) => {
        const obj = d as z.infer<typeof budgetBaseSchema>;
        return !(obj.periodType === "custom" && obj.isRecurring);
      },
      { message: "Custom date-range budgets cannot be marked recurring.", path: ["isRecurring"] },
    )
    .refine(
      (d: unknown) => {
        const obj = d as z.infer<typeof budgetBaseSchema>;
        return obj.periodType !== "custom" || Boolean(obj.endDate && obj.endDate >= obj.startDate);
      },
      { message: "Custom budget end date must be on or after the start date.", path: ["endDate"] },
    );
}

export const budgetCreateSchema = applyBudgetRefinements(budgetBaseSchema);

export const budgetUpdateSchema = applyBudgetRefinements(
  budgetBaseSchema.extend({
    budgetId: z.string().uuid("Invalid budget ID."),
  }),
);

export const budgetStatusUpdateSchema = z.object({
  budgetId: z.string().uuid("Invalid budget ID."),
  workspaceId: z.string().uuid("Invalid workspace ID."),
  status: z.enum(["active", "paused", "completed", "archived"]),
});

export const approvalPolicyUpsertSchema = z.object({
  workspaceId: z.string().uuid("Select a valid company or Personal workspace."),
  operationType: z.enum(["money_out", "budget_change"]),
  isEnabled: z.boolean(),
  requireAllOperations: z.boolean().default(false),
  minAmount: z.coerce
    .number()
    .min(0, "Minimum threshold cannot be negative.")
    .max(1_000_000_000, "Threshold exceeds supported maximum."),
  categoryRules: z.array(z.string().trim().min(1).max(80)).max(40).default([]),
  amountTiers: z
    .array(
      z.object({
        minAmount: z.coerce.number().min(0).max(1_000_000_000),
        requiredApprovals: z.coerce.number().int().min(1).max(5),
      }),
    )
    .max(5)
    .default([]),
  eligibleRoles: z
    .array(z.enum(["owner", "admin", "member"]))
    .min(1, "Select at least one eligible approver role.")
    .default(["owner", "admin"]),
  requiredApprovals: z.coerce.number().int().min(1).max(5).default(1),
});

export const approvalDecisionSchema = z
  .object({
    requestId: z.string().uuid("Invalid approval request ID."),
    decision: z.enum(["approved", "rejected", "cancelled"]),
    comment: optionalTrimmed(1000),
  })
  .refine(
    (d) =>
      d.decision !== "rejected" ||
      Boolean(d.comment && d.comment.trim().length >= 3),
    {
      message: "Please provide a clear rejection reason (at least 3 characters).",
      path: ["comment"],
    },
  );

export const platformWorkspaceStatusSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID."),
  nextStatus: z.enum(["active", "suspended"]),
  reason: z
    .string()
    .trim()
    .min(3, "Provide a clear reason (at least 3 characters).")
    .max(500, "Reason is too long."),
});

export const platformUserStatusSchema = z.object({
  userId: z.string().uuid("Invalid user ID."),
  nextStatus: z.enum(["active", "suspended"]),
  reason: z
    .string()
    .trim()
    .min(3, "Provide a clear reason (at least 3 characters).")
    .max(500, "Reason is too long."),
});

export const platformAdminGrantSchema = z.object({
  email: z
    .string()
    .trim()
    .email("Enter a valid registered user email address.")
    .max(255),
  reason: z
    .string()
    .trim()
    .min(3, "Provide a justification reason (at least 3 characters).")
    .max(500, "Reason is too long."),
});

export const platformAdminRevokeSchema = z.object({
  userId: z.string().uuid("Invalid administrator user ID."),
  reason: z
    .string()
    .trim()
    .min(3, "Provide a clear revocation reason (at least 3 characters).")
    .max(500, "Reason is too long."),
});

export const documentMetadataUpdateSchema = z.object({
  documentId: z.string().uuid("Invalid document ID."),
  workspaceId: z.string().uuid("Select a valid source."),
  targetWorkspaceId: z.string().uuid("Select a valid destination.").optional(),
  title: z
    .string()
    .trim()
    .min(2, "Document name must be at least 2 characters.")
    .max(160, "Document name must be 160 characters or fewer."),
  category: z.enum(DOCUMENT_CATEGORIES),
  customCategoryId: optionalTrimmed(80),
  personId: optionalUuid("Select a valid person."),
  transactionId: optionalUuid("Select a valid transaction."),
  projectId: optionalUuid("Select a valid project."),
});

export const documentCategoryCreateSchema = z.object({
  workspaceId: z.string().uuid("Select a valid source."),
  name: z
    .string()
    .trim()
    .min(2, "Category name must be at least 2 characters.")
    .max(60, "Category name must be 60 characters or fewer."),
  description: optionalTrimmed(200),
  icon: optionalTrimmed(32),
  color: optionalTrimmed(32),
});

export const documentCategoryUpdateSchema = z.object({
  workspaceId: z.string().uuid("Select a valid source."),
  categoryId: z.string().trim().min(1, "Invalid category ID.").max(80),
  name: z
    .string()
    .trim()
    .min(2, "Category name must be at least 2 characters.")
    .max(60, "Category name must be 60 characters or fewer."),
  description: optionalTrimmed(200),
  icon: optionalTrimmed(32),
  color: optionalTrimmed(32),
});

export const documentCategoryArchiveSchema = z.object({
  workspaceId: z.string().uuid("Select a valid source."),
  categoryId: z.string().trim().min(1, "Invalid category ID.").max(80),
  archived: z.boolean(),
});

export const documentCategoryDeleteSchema = z.object({
  workspaceId: z.string().uuid("Select a valid source."),
  categoryId: z.string().trim().min(1, "Invalid category ID.").max(80),
  reassignToCategory: z.enum(DOCUMENT_CATEGORIES).optional(),
  reassignToCustomCategoryId: optionalTrimmed(80),
});

export interface StoredDocumentCategory {
  id: string;
  name: string;
  description?: string | null;
  icon?: string | null;
  color?: string | null;
  archived?: boolean;
  createdAt?: string;
}

export function parseDocumentCategoriesFromSettings(
  workspaceId: string,
  settings: unknown,
): {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  icon: string | null;
  color: string | null;
  archived: boolean;
  createdAt: string;
}[] {
  if (!settings || typeof settings !== "object") return [];
  const raw = (settings as { document_categories?: unknown }).document_categories;
  if (!Array.isArray(raw)) return [];
  const out: {
    id: string;
    workspaceId: string;
    name: string;
    description: string | null;
    icon: string | null;
    color: string | null;
    archived: boolean;
    createdAt: string;
  }[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      workspaceId,
      name,
      description:
        typeof obj.description === "string" && obj.description.trim()
          ? obj.description.trim()
          : null,
      icon:
        typeof obj.icon === "string" && obj.icon.trim()
          ? obj.icon.trim()
          : null,
      color:
        typeof obj.color === "string" && obj.color.trim()
          ? obj.color.trim()
          : null,
      archived: obj.archived === true,
      createdAt:
        typeof obj.createdAt === "string" && obj.createdAt
          ? obj.createdAt
          : new Date(0).toISOString(),
    });
  }
  return out;
}

export function parseDocumentCategoryAssignmentsFromSettings(
  settings: unknown,
): Record<string, string> {
  if (!settings || typeof settings !== "object") return {};
  const raw = (settings as { document_category_assignments?: unknown })
    .document_category_assignments;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [docId, catId] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof docId === "string" && typeof catId === "string" && catId.trim()) {
      out[docId] = catId.trim();
    }
  }
  return out;
}




