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
  status?: "active" | "suspended";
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
  | "quarter"
  | "year"
  | "custom";

export type ComparisonMode =
  | "previous_period"
  | "previous_month"
  | "previous_year";

export interface MonthlyCashFlowPoint {
  month: string;
  received: number;
  paid: number;
}

export interface MoneySourceBreakdownItem {
  workspaceId: string;
  workspaceName: string;
  workspaceKind: "company" | "personal";
  received: number;
  paid: number;
  net: number;
  count: number;
}

export interface MoneyMethodBreakdownItem {
  method: PaymentMethod;
  received: number;
  paid: number;
  net: number;
  count: number;
}

export interface MoneyReportingSummary {
  preset: DateRangePreset;
  periodLabel: string;
  totalCashPosition: number;
  receivedInPeriod: number;
  paidInPeriod: number;
  netCashFlow: number;
  prevReceivedInPeriod: number;
  prevPaidInPeriod: number;
  pendingInPeriod: number;
  pendingOutPeriod: number;
  pendingInTotal: number;
  pendingOutTotal: number;
  pendingCount: number;
  totalReceivables: number;
  receivablesCount: number;
  totalPayables: number;
  payablesCount: number;
  monthlyCashFlow: MonthlyCashFlowPoint[];
  sourceBreakdown: MoneySourceBreakdownItem[];
  methodBreakdown: MoneyMethodBreakdownItem[];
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
  propertyId?: string | null;
  propertyName?: string | null;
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
  website?: string | null;
  gstin: string | null;
  signatoryName?: string | null;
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
  projectId?: string | null;
  projectName?: string | null;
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
  aiScore?: number | null;
  aiInsights?: {
    lead_temperature?: "hot" | "warm" | "cold";
    lead_score?: number;
    lead_score_explanation?: string;
    recommended_next_action?: string;
    customer_intent?: string | null;
    property_or_product_interest?: string | null;
    budget_min_inr?: number | null;
    budget_max_inr?: number | null;
    budget_text?: string | null;
    preferred_location?: string | null;
    preferred_locations?: string[];
    landmarks_mentioned?: string[];
    land_type?: string | null;
    legal_terms?: string[];
    plot_or_flat_size?: string | null;
    purchase_timeline?: string | null;
    office_visit_date?: string | null;
    office_visit_time?: string | null;
    office_visit_purpose?: string | null;
    office_visit_status?: string | null;
    site_visit_date?: string | null;
    site_visit_time?: string | null;
    site_visit_location?: string | null;
    site_visit_status?: string | null;
    meeting_date?: string | null;
    meeting_time?: string | null;
    suggested_follow_up_date?: string | null;
    follow_up_time?: string | null;
    follow_up_purpose?: string | null;
    follow_up_status?: string | null;
    payment_or_booking_date?: string | null;
    confirmed_by_user?: boolean;
    structured_notes?: string[];
    customer_objections?: string[];
    customer_statements?: string[];
    agent_assumptions?: string[];
    spoken_language_summary?: string | null;
    customer_name_evidence?: string | null;
    field_confidence?: {
      customer_name?: "high" | "medium" | "low";
      interest?: "high" | "medium" | "low";
      budget?: "high" | "medium" | "low";
      location?: "high" | "medium" | "low";
      size?: "high" | "medium" | "low";
      timeline?: "high" | "medium" | "low";
      overall?: "high" | "medium" | "low";
    };
    transcript?: string;
  } | null;
  voiceCaptures?: {
    id: string;
    documentId: string | null;
    durationSeconds: number | null;
    transcript: string | null;
    createdAt: string;
  }[];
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

export interface WorkspaceDocumentCategory {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  icon: string | null;
  color: string | null;
  archived: boolean;
  createdAt: string;
}

export interface DocumentMetadataRecord {
  id: string;
  workspaceId: string;
  workspaceName: string;
  category: DocumentCategory;
  customCategoryId?: string | null;
  customCategoryName?: string | null;
  title: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  r2ObjectKey: string;
  storageProvider?: "supabase" | "r2";
  storageObjectKey?: string;
  personId: string | null;
  personName: string | null;
  transactionId: string | null;
  transactionPurpose?: string | null;
  projectId: string | null;
  projectName?: string | null;
  propertyId?: string | null;
  propertyName?: string | null;
  leadId?: string | null;
  leadName?: string | null;
  projectFolderId?: string | null;
  projectFolderName?: string | null;
  folderId?: string | null;
  collectionId?: string | null;
  docSection?: DocumentSection | null;
  isPersonalVault?: boolean;
  lastAccessedAt?: string | null;
  associations?: DocumentAssociationRecord[];
  sourceDocumentId?: string | null;
  createdAt: string;
}

export type DocumentSection =
  | "personal"
  | "customer"
  | "lead"
  | "project"
  | "property"
  | "company"
  | "financial_proof"
  | "unsorted";

export type PropertyType =
  | "land"
  | "plot"
  | "residential"
  | "commercial"
  | "agricultural"
  | "mixed_use"
  | "other";

export type PropertyStatus =
  | "prospect"
  | "acquired"
  | "developing"
  | "ready_for_sale"
  | "partially_sold"
  | "sold"
  | "active"
  | "on_hold"
  | "archived";

export type PropertyAreaUnit =
  | "sqft"
  | "sqm"
  | "sqyd"
  | "katha"
  | "bigha"
  | "lecha"
  | "acre"
  | "hectare"
  | "decimal"
  | "other";

export interface PropertyRecord {
  id: string;
  workspaceId: string;
  workspaceName: string;
  projectId: string | null;
  projectName: string | null;
  name: string;
  propertyType: PropertyType;
  status: PropertyStatus;
  location: string | null;
  address: string | null;
  areaValue: number | null;
  areaUnit: PropertyAreaUnit | null;
  ownershipStatus: string | null;
  acquisitionDate: string | null;
  possessionDate: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PropertyBudgetRecord {
  id: string;
  workspaceId: string;
  propertyId: string;
  category: string;
  budgetAmount: number;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectFolderRecord {
  id: string;
  workspaceId: string;
  projectId: string;
  name: string;
  createdAt: string;
}

export type DocumentFolderScopeType =
  | "personal"
  | "company"
  | "project"
  | "property"
  | "audio"
  | "payment_proof"
  | "other"
  | "collection";

export interface DocumentCollectionRecord {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  icon: string | null;
  color: string | null;
  kind?: "vault" | "collection";
  vaultType?: "personal" | "company" | "project" | "other" | null;
  parentScope?: string | null;
  category?: string | null;
  createdBy: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DeletedDocumentRecord {
  id: string;
  workspaceId: string;
  workspaceName: string;
  title: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  category: DocumentCategory;
  transactionId: string | null;
  leadId: string | null;
  deletedAt: string;
}

export interface DocumentFolderRecord {
  id: string;
  workspaceId: string;
  parentFolderId: string | null;
  scopeType: DocumentFolderScopeType;
  projectId: string | null;
  propertyId: string | null;
  collectionId?: string | null;
  name: string;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DeletedFolderRecord {
  id: string;
  workspaceId: string;
  workspaceName: string;
  parentFolderId: string | null;
  scopeType: DocumentFolderScopeType;
  name: string;
  nestedFolderCount: number;
  containedFileCount: number;
  deletedAt: string;
}

export interface DocumentAssociationRecord {
  id: string;
  workspaceId: string;
  documentId: string;
  contextType:
    | "personal"
    | "customer"
    | "lead"
    | "project"
    | "property"
    | "company"
    | "financial_proof";
  personId: string | null;
  leadId: string | null;
  projectId: string | null;
  propertyId: string | null;
  transactionId: string | null;
  projectFolderId: string | null;
  docType: string | null;
  createdAt: string;
}

import type {
  AuditActionKind,
  AuditChangeDiff,
  AuditModuleKey,
} from "../lib/audit/audit-log-utils.ts";
import type {
  RecurringCustomUnit,
  RecurringExecutionMode,
  RecurringFrequency,
  RecurringScheduleStatus,
} from "../lib/finance/recurring.ts";
import type {
  NotificationCategory,
  NotificationEntityType,
  NotificationEventType,
  NotificationSeverity,
  ReminderLinkableEntityType,
  ReminderPriority,
  ReminderStatus,
} from "../lib/notifications/notification-utils.ts";
import type {
  BudgetHealthTone,
  BudgetKind,
  BudgetPeriodType,
  BudgetScopeType,
  BudgetStatus,
} from "../lib/budgets/budget-utils.ts";
import type {
  ApprovalAmountTier,
  ApprovalDecisionAction,
  ApprovalOperationType,
  ApprovalPolicyOperationType,
  ApprovalRequestStatus,
  EligibleApproverRole,
  WorkspaceMemberRole,
} from "../lib/approvals/approval-utils.ts";

export interface RecurringScheduleRecord {
  id: string;
  workspaceId: string;
  workspaceName: string;
  workspaceKind: "company" | "personal";
  personId: string | null;
  personName: string | null;
  projectId: string | null;
  projectName: string | null;
  direction: "in" | "out";
  title: string;
  amount: number;
  currency: "INR";
  category: string;
  paymentMethod: PaymentMethod;
  notes: string | null;
  frequency: RecurringFrequency;
  customInterval: number;
  customUnit: RecurringCustomUnit;
  executionMode: RecurringExecutionMode;
  startDate: string;
  endDate: string | null;
  anchorDay: number;
  nextRunDate: string | null;
  lastRunDate: string | null;
  occurrencesGenerated: number;
  status: RecurringScheduleStatus;
  createdAt: string;
}

export interface RecurringOccurrenceRecord {
  id: string;
  scheduleId: string;
  workspaceId: string;
  occurrenceDate: string;
  status: "generated" | "skipped";
  transactionId: string | null;
  createdAt: string;
}

export interface NotificationRecord {
  id: string;
  workspaceId: string;
  workspaceName: string;
  workspaceKind: "company" | "personal";
  userId: string;
  category: NotificationCategory;
  eventType: NotificationEventType;
  severity: NotificationSeverity;
  title: string;
  body: string | null;
  entityType: NotificationEntityType | null;
  entityId: string | null;
  actionHref: string;
  dueDate: string | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface ReminderRecord {
  id: string;
  workspaceId: string;
  workspaceName: string;
  workspaceKind: "company" | "personal";
  userId: string;
  title: string;
  description: string | null;
  dueDate: string;
  dueTime: string | null;
  dueAt: string;
  priority: ReminderPriority;
  status: ReminderStatus;
  entityType: ReminderLinkableEntityType | null;
  entityId: string | null;
  entityLabel: string | null;
  completedAt: string | null;
  dismissedAt: string | null;
  createdAt: string;
}

export interface BudgetPeriodRecord {
  id: string;
  budgetId: string;
  workspaceId: string;
  periodLabel: string;
  periodStart: string;
  periodEnd: string;
  allocatedAmount: number;
  status: "active" | "closed";
  actualAmount?: number;
  pendingAmount?: number;
  percentUsed?: number;
  createdAt: string;
}

export interface BudgetRecord {
  id: string;
  workspaceId: string;
  workspaceName: string;
  workspaceKind: "company" | "personal";
  name: string;
  budgetKind: BudgetKind;
  scopeType: BudgetScopeType;
  amount: number;
  currency: "INR";
  category: string | null;
  projectId: string | null;
  projectName: string | null;
  periodType: BudgetPeriodType;
  isRecurring: boolean;
  startDate: string;
  endDate: string;
  alertThresholds: number[];
  status: BudgetStatus;
  notes: string | null;
  actualAmount: number;
  pendingAmount: number;
  remainingAmount: number;
  overAmount: number;
  percentUsed: number;
  percentWithPending: number;
  healthTone: BudgetHealthTone;
  settledTxCount: number;
  pendingTxCount: number;
  prevActualAmount: number;
  createdAt: string;
}

export interface ApprovalPolicyRecord {
  id?: string;
  workspaceId: string;
  workspaceName: string;
  operationType: ApprovalPolicyOperationType;
  isEnabled: boolean;
  requireAllOperations: boolean;
  minAmount: number;
  categoryRules: string[];
  amountTiers: ApprovalAmountTier[];
  eligibleRoles: EligibleApproverRole[];
  requiredApprovals: number;
  policyVersion: number;
  updatedAt?: string;
}

export interface ApprovalDecisionRecord {
  id: string;
  requestId: string;
  workspaceId: string;
  actorUserId: string;
  actorName: string;
  actorRole: WorkspaceMemberRole | string;
  decision: ApprovalDecisionAction;
  comment: string | null;
  createdAt: string;
}

export interface ApprovalRequestRecord {
  id: string;
  requestNumber: string;
  workspaceId: string;
  workspaceName: string;
  workspaceKind: "company" | "personal";
  requesterUserId: string;
  requesterName: string;
  operationType: ApprovalOperationType;
  status: ApprovalRequestStatus;
  amount: number | null;
  summary: string;
  payload: Record<string, unknown>;
  policyId: string | null;
  policyVersion: number;
  policySnapshot: {
    eligibleRoles?: EligibleApproverRole[];
    requiredApprovals?: number;
    minAmount?: number;
    categoryRules?: string[];
  };
  requiredApprovals: number;
  approvalsCount: number;
  executedEntityType: "transaction" | "budget" | null;
  executedEntityId: string | null;
  decisionReason: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
  decisions?: ApprovalDecisionRecord[];
}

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
