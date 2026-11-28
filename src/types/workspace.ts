export type WorkspaceKind = "consolidated" | "company" | "personal";

export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  avatarUrl: string | null;
  createdAt: string;
}

export interface Workspace {
  id: string;
  name: string;
  shortLabel: string;
  kind: WorkspaceKind;
  businessType?: string | null;
  industryOrSubtitle: string;
  accentHex: string;
  currency: "INR";
  ownerUserId?: string;
  createdAt?: string;
  updatedAt?: string;
}

export type PersonRole =
  | "customer"
  | "vendor"
  | "contractor"
  | "employee"
  | "supplier"
  | "property_owner"
  | "broker"
  | "labour"
  | "business_partner"
  | "friend"
  | "other";

export type PaymentMethod =
  | "upi"
  | "bank_transfer"
  | "cash"
  | "cheque"
  | "card"
  | "other";

export type PaymentStatus =
  | "pending"
  | "initiated"
  | "recorded"
  | "proof_attached"
  | "reconciled"
  | "cancelled";

export type LeadStage =
  | "new"
  | "contacted"
  | "follow_up"
  | "qualified"
  | "negotiation"
  | "converted"
  | "lost";

export type LeadSource =
  | "phone"
  | "whatsapp"
  | "instagram"
  | "facebook"
  | "website"
  | "referral"
  | "walk_in"
  | "other";

export type LeadPriority = "hot" | "warm" | "cold";

export type TaskPriority = "high" | "medium" | "low";
export type TaskStatus = "pending" | "in_progress" | "completed";

export type ProjectStatus =
  | "planning"
  | "active"
  | "on_hold"
  | "completed"
  | "cancelled";

export type DocumentCategory =
  | "bills"
  | "invoices"
  | "payment_proofs"
  | "contracts"
  | "agreements"
  | "receipts"
  | "property_documents"
  | "gst_documents"
  | "project_photos"
  | "audio_notes"
  | "other";

export type QuickCaptureRecordType =
  | "note"
  | "money_in"
  | "money_out"
  | "expense"
  | "lead"
  | "task";

export type DateRangePreset =
  | "today"
  | "week"
  | "month"
  | "last_month"
  | "year"
  | "custom";

export interface MonthlyCashFlowPoint {
  month: string;
  received: number;
  paid: number;
}

export interface PersonWorkspaceAssociation {
  id?: string;
  personId: string;
  workspaceId: string;
  workspaceName: string;
  workspaceKind: "company" | "personal";
  roles: PersonRole[];
  companyNotes: string | null;
  tags: string[];
  isActive: boolean;
  associatedAt: string;
}

export interface PersonWorkspaceFinancialBreakdown {
  workspaceId: string;
  workspaceName: string;
  workspaceKind: "company" | "personal";
  totalReceived: number;
  totalPaid: number;
  pendingReceived: number;
  pendingPaid: number;
  txCount: number;
  lastTransactionAt: string | null;
}

export interface PersonRecord {
  id: string;
  workspaceId: string;
  workspaceName: string;
  fullName: string;
  countryCode: string;
  mobile: string | null;
  alternatePhone: string | null;
  email: string | null;
  roles: PersonRole[];
  address: string | null;
  city: string | null;
  notes: string | null;
  generalNotes: string | null;
  businessName: string | null;
  gstin: string | null;
  tags: string[];
  lastContactedAt: string | null;
  createdAt: string;
  totalReceived: number;
  totalPaid: number;
  pendingReceived: number;
  pendingPaid: number;
  lastTransactionAt: string | null;
  associations: PersonWorkspaceAssociation[];
  upiAccounts?: PersonUpiRecord[];
}

export interface PersonUpiRecord {
  id: string;
  workspaceId: string;
  personId: string;
  upiId: string;
  displayName: string | null;
  label: string | null;
  isActive: boolean;
  isDefault: boolean;
  qrDocumentId: string | null;
  createdAt: string;
}

export interface TransactionRecord {
  id: string;
  workspaceId: string;
  workspaceName: string;
  workspaceKind: "company" | "personal";
  personId: string | null;
  personName: string | null;
  projectId: string | null;
  projectName: string | null;
  obligationId: string | null;
  direction: "in" | "out";
  amount: number;
  currency: string;
  transactionDate: string;
  purpose: string;
  category: string;
  paymentMethod: PaymentMethod;
  referenceNumber: string | null;
  status: PaymentStatus;
  notes: string | null;
  documents?: {
    id: string;
    title: string;
    fileName: string;
    fileSizeBytes: number;
  }[];
  createdAt: string;
}

export interface WorkspaceCustomCategory {
  id: string;
  workspaceId: string;
  name: string;
  direction: "in" | "out";
  archived: boolean;
  createdAt: string;
}

export interface WorkspaceVoucherBranding {
  workspaceId: string;
  legalOrDisplayName: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  gstin: string | null;
  logoDataUrl: string | null;
}

export interface ObligationRecord {
  id: string;
  workspaceId: string;
  workspaceName: string;
  personId: string | null;
  personName: string | null;
  projectId: string | null;
  direction: "receivable" | "payable";
  title: string;
  expectedAmount: number;
  settledAmount: number;
  remainingAmount: number;
  dueDate: string | null;
  status: "open" | "partial" | "settled" | "cancelled";
  notes: string | null;
  createdAt: string;
}

export interface LeadRecord {
  id: string;
  workspaceId: string;
  workspaceName: string;
  linkedPersonId: string | null;
  leadName: string;
  mobile: string | null;
  email: string | null;
  source: LeadSource;
  interest: string | null;
  requirements: string | null;
  location: string | null;
  budget: number | null;
  expectedValue: number | null;
  priority: LeadPriority;
  stage: LeadStage;
  nextFollowUpAt: string | null;
  notes: string | null;
  convertedAt: string | null;
  createdAt: string;
}

export interface LeadActivityRecord {
  id: string;
  workspaceId: string;
  leadId: string;
  activityType:
    | "note"
    | "call"
    | "meeting"
    | "follow_up"
    | "status_change"
    | "quotation"
    | "conversion";
  summary: string;
  createdAt: string;
}

export interface TaskRecord {
  id: string;
  workspaceId: string;
  workspaceName: string;
  title: string;
  description: string | null;
  dueAt: string | null;
  priority: TaskPriority;
  status: TaskStatus;
  completedAt: string | null;
  personId: string | null;
  personName: string | null;
  leadId: string | null;
  leadName: string | null;
  projectId: string | null;
  projectName: string | null;
  createdAt: string;
}

export interface ProjectRecord {
  id: string;
  workspaceId: string;
  workspaceName: string;
  name: string;
  location: string | null;
  description: string | null;
  status: ProjectStatus;
  startDate: string | null;
  expectedCompletionDate: string | null;
  budget: number | null;
  totalInflow: number;
  totalOutflow: number;
  pendingInflow: number;
  pendingOutflow: number;
  taskCount: number;
  createdAt: string;
}

export interface NoteRecord {
  id: string;
  workspaceId: string;
  workspaceName: string;
  title: string | null;
  content: string;
  personId: string | null;
  personName?: string | null;
  leadId: string | null;
  leadName?: string | null;
  projectId: string | null;
  projectName?: string | null;
  createdAt: string;
}

export interface DocumentMetadataRecord {
  id: string;
  workspaceId: string;
  workspaceName: string;
  category: DocumentCategory;
  title: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  r2ObjectKey: string;
  personId: string | null;
  personName: string | null;
  transactionId: string | null;
  projectId: string | null;
  createdAt: string;
}

import type {
  AuditActionKind,
  AuditChangeDiff,
  AuditModuleKey,
} from "../lib/audit/audit-log-utils.ts";

export interface AuditLogItem {
  id: string;
  workspaceId: string | null;
  workspaceName: string | null;
  actorUserId: string | null;
  actorDisplayName: string;
  action: string;
  actionKind: AuditActionKind;
  actionLabel: string;
  entityType: string;
  entityId: string | null;
  entityName: string | null;
  moduleKey: AuditModuleKey;
  moduleLabel: string;
  summary: string;
  source: string | null;
  changes: AuditChangeDiff[];
  href: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}
