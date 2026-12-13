export type AuditModuleKey =
  | "finance"
  | "people"
  | "upi"
  | "projects"
  | "workspace"
  | "documents"
  | "leads"
  | "tasks"
  | "reminders"
  | "other";

export type AuditActionKind = "create" | "update" | "delete" | "restore";

export interface AuditChangeDiff {
  field: string;
  label: string;
  previous: string | null;
  next: string | null;
}

export interface NormalizedAuditFields {
  actorUserId: string | null;
  actorDisplayName: string;
  moduleKey: AuditModuleKey;
  moduleLabel: string;
  actionKind: AuditActionKind;
  actionLabel: string;
  entityName: string | null;
  summary: string;
  source: string | null;
  changes: AuditChangeDiff[];
  safeMetadata: Record<string, string | number | boolean | null>;
  href: string | null;
}

const SENSITIVE_KEY_RE =
  /(password|passcode|secret|token|cookie|auth|credential|api[-_]?key|private[-_]?key|service[-_]?role|r2_object_key|signed[-_]?url)/i;

function formatScalarValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    const items = value
      .map((item) => formatScalarValue(item))
      .filter((v): v is string => v !== null && v.length > 0);
    return items.length > 0 ? items.join(", ") : "None";
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^data:image\//i.test(trimmed)) return "[Image data redacted]";
    if (/^(bearer\s+|eyJ)[A-Za-z0-9._-]+/i.test(trimmed)) return "[Redacted]";
    return trimmed.length > 220 ? `${trimmed.slice(0, 217)}...` : trimmed;
  }
  if (typeof value === "object") {
    return "[Structured value]";
  }
  return String(value);
}

/**
 * Strips sensitive keys, tokens, base64 images, and oversized nested objects
 * before audit metadata leaves the server or renders in the UI.
 */
export function sanitizeAuditMetadata(
  raw: Record<string, unknown> | null | undefined,
): Record<string, string | number | boolean | null> {
  if (!raw || typeof raw !== "object") return {};
  const clean: Record<string, string | number | boolean | null> = {};

  for (const [key, val] of Object.entries(raw)) {
    if (
      key === "changes" ||
      key === "actor_name" ||
      key === "entity_name" ||
      key === "source"
    ) {
      continue;
    }
    if (SENSITIVE_KEY_RE.test(key)) {
      continue;
    }
    if (/logoDataUrl/i.test(key)) {
      clean[key] = val ? "[Logo configured]" : null;
      continue;
    }
    if (typeof val === "string") {
      clean[key] = formatScalarValue(val);
    } else if (typeof val === "number" || typeof val === "boolean") {
      clean[key] = val;
    } else if (Array.isArray(val)) {
      clean[key] = formatScalarValue(val);
    }
  }
  return clean;
}

export function resolveAuditModuleKey(entityType: string): AuditModuleKey {
  const normalized = entityType.trim().toLowerCase();
  if (
    normalized === "transaction" ||
    normalized === "payment_obligations" ||
    normalized === "recurring_schedules" ||
    normalized === "budgets" ||
    normalized === "approval_requests" ||
    normalized === "approval_policies"
  ) {
    return "finance";
  }
  if (normalized === "people" || normalized === "person_workspace_links") {
    return "people";
  }
  if (normalized === "person_upi_accounts") {
    return "upi";
  }
  if (normalized === "projects" || normalized === "project_person_links") {
    return "projects";
  }
  if (normalized === "workspace" || normalized === "workspace_settings") {
    return "workspace";
  }
  if (normalized === "document_metadata") {
    return "documents";
  }
  if (normalized === "leads" || normalized === "lead_activities") {
    return "leads";
  }
  if (normalized === "tasks") {
    return "tasks";
  }
  if (normalized === "reminders" || normalized === "notifications") {
    return "reminders";
  }
  return "other";
}

const MODULE_LABELS: Record<AuditModuleKey, string> = {
  finance: "Finance",
  people: "People",
  upi: "UPI",
  projects: "Projects",
  workspace: "Workspace",
  documents: "Documents",
  leads: "Leads",
  tasks: "Tasks",
  reminders: "Reminders",
  other: "System",
};

export function resolveAuditActionKind(
  action: string,
  metadata?: Record<string, unknown> | null,
): AuditActionKind {
  const lower = action.trim().toLowerCase();
  if (lower.endsWith(".restored")) return "restore";
  if (lower.endsWith(".deleted") || lower.endsWith(".soft_deleted")) {
    return "delete";
  }
  if (lower.endsWith(".cancelled")) return "delete";
  if (
    lower.endsWith(".created") ||
    lower.endsWith(".occurrence_generated") ||
    lower.endsWith(".submitted")
  ) {
    return "create";
  }

  if (metadata && Array.isArray(metadata.changes)) {
    const activeChange = (metadata.changes as Record<string, unknown>[]).find(
      (c) => c && c.field === "is_active" && c.previous === false && c.next === true,
    );
    if (activeChange) return "restore";
  }

  return "update";
}

/**
 * Extracts structured before/after diffs from either Migration 009's `changes`
 * array or legacy Migration 002/006 `previous_*` / `new_*` metadata keys.
 */
export function extractAuditChanges(
  raw: Record<string, unknown> | null | undefined,
): AuditChangeDiff[] {
  if (!raw || typeof raw !== "object") return [];
  const diffs: AuditChangeDiff[] = [];
  const seenFields = new Set<string>();

  if (Array.isArray(raw.changes)) {
    for (const item of raw.changes) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const field = typeof obj.field === "string" ? obj.field : "";
      if (!field || SENSITIVE_KEY_RE.test(field) || seenFields.has(field)) {
        continue;
      }
      seenFields.add(field);
      const label =
        typeof obj.label === "string" && obj.label.trim()
          ? obj.label.trim()
          : field.replace(/_/g, " ");
      diffs.push({
        field,
        label,
        previous: formatScalarValue(obj.previous),
        next: formatScalarValue(obj.next),
      });
    }
  }

  const legacyPairs: [string, string, string, string][] = [
    ["amount", "Amount", "previous_amount", "new_amount"],
    ["status", "Status", "previous_status", "new_status"],
    ["name", "Workspace Name", "previous_name", "new_name"],
    [
      "business_type",
      "Business Type",
      "previous_business_type",
      "new_business_type",
    ],
  ];

  for (const [field, label, prevKey, nextKey] of legacyPairs) {
    if (seenFields.has(field)) continue;
    if (prevKey in raw || nextKey in raw) {
      const prevStr = formatScalarValue(raw[prevKey]);
      const nextStr = formatScalarValue(raw[nextKey]);
      if (prevStr !== nextStr) {
        seenFields.add(field);
        diffs.push({
          field,
          label,
          previous: prevStr,
          next: nextStr,
        });
      }
    }
  }

  return diffs;
}

export function formatActionLabel(
  action: string,
  moduleKey: AuditModuleKey,
  metadata?: Record<string, unknown> | null,
): string {
  const direction =
    metadata && typeof metadata.direction === "string" ? metadata.direction : null;
  const lower = action.trim().toLowerCase();

  if (moduleKey === "finance" && lower.startsWith("transaction.")) {
    const dirLabel =
      direction === "in"
        ? "Money In"
        : direction === "out"
          ? "Money Out"
          : "Transaction";
    if (lower.endsWith(".created")) return `${dirLabel} Created`;
    if (lower.endsWith(".updated")) return `${dirLabel} Updated`;
    if (lower.endsWith(".soft_deleted")) {
      return `${dirLabel} Moved to Recycle Bin`;
    }
    if (lower.endsWith(".restored")) return `${dirLabel} Restored`;
    if (lower.endsWith(".deleted")) {
      return metadata?.permanent
        ? `${dirLabel} Permanently Deleted`
        : `${dirLabel} Deleted`;
    }
  }

  const labelMap: Record<string, string> = {
    "people.created": "Person Created",
    "people.updated": "Person Updated",
    "people.deleted": "Person Deleted",
    "person_upi_accounts.created": "UPI Added",
    "person_upi_accounts.updated": "UPI Updated",
    "person_upi_accounts.restored": "UPI Restored",
    "person_upi_accounts.deleted": "UPI Removed",
    "projects.created": "Project Created",
    "projects.updated": "Project Updated",
    "projects.deleted": "Project Deleted",
    "workspace.created": "Workspace Created",
    "workspace.updated": "Workspace Updated",
    "workspace_settings.updated": "Workspace Settings Updated",
    "document_metadata.created": "Document Attached",
    "document_metadata.soft_deleted": "Document Moved to Recycle Bin",
    "document_metadata.restored": "Document Restored",
    "document_metadata.deleted": metadata?.permanent
      ? "Document Permanently Deleted"
      : "Document Removed",
    "leads.created": "Lead Created",
    "leads.updated": "Lead Updated",
    "leads.deleted": "Lead Deleted",
    "tasks.created": "Task Created",
    "tasks.updated": "Task Updated",
    "tasks.deleted": "Task Deleted",
    "payment_obligations.created": "Obligation Created",
    "payment_obligations.updated": "Obligation Updated",
    "payment_obligations.deleted": "Obligation Deleted",
    "recurring_schedules.created": "Recurring Schedule Created",
    "recurring_schedules.updated": "Recurring Schedule Updated",
    "recurring_schedules.paused": "Recurring Schedule Paused",
    "recurring_schedules.resumed": "Recurring Schedule Resumed",
    "recurring_schedules.cancelled": "Recurring Schedule Cancelled",
    "recurring_schedules.completed": "Recurring Schedule Completed",
    "recurring_schedules.occurrence_generated": "Recurring Occurrence Generated",
    "recurring_schedules.occurrence_skipped": "Recurring Occurrence Skipped",
    "reminders.created": "Reminder Created",
    "reminders.updated": "Reminder Updated",
    "reminders.completed": "Reminder Completed",
    "reminders.dismissed": "Reminder Dismissed",
    "reminders.reopened": "Reminder Reopened",
    "reminders.deleted": "Reminder Deleted",
    "budgets.created": "Budget Created",
    "budgets.updated": "Budget Updated",
    "budgets.paused": "Budget Paused",
    "budgets.resumed": "Budget Resumed",
    "budgets.completed": "Budget Completed",
    "budgets.archived": "Budget Archived",
    "approval_policies.created": "Approval Policy Created",
    "approval_policies.updated": "Approval Policy Updated",
    "approval_requests.draft_saved": "Approval Draft Saved",
    "approval_requests.submitted": "Request Submitted",
    "approval_requests.step_approved": "Approval Step Recorded",
    "approval_requests.approved": "Request Approved",
    "approval_requests.rejected": "Request Rejected",
    "approval_requests.cancelled": "Request Cancelled",
  };

  if (labelMap[lower]) return labelMap[lower];
  return lower
    .split(".")
    .map((p) => p.replace(/_/g, " "))
    .join(" · ");
}

export function resolveAuditEntityHref(
  entityType: string,
  entityId: string | null,
  actionKind: AuditActionKind,
  metadata?: Record<string, unknown> | null,
): string | null {
  if (!entityId || actionKind === "delete") return null;
  const t = entityType.trim().toLowerCase();
  if (t === "transaction") return `/money/${entityId}`;
  if (t === "people") return `/people/${entityId}`;
  if (t === "leads") return `/leads/${entityId}`;
  if (t === "person_upi_accounts") {
    const pid =
      metadata && typeof metadata.person_id === "string"
        ? metadata.person_id
        : null;
    return pid ? `/people/${pid}` : null;
  }
  if (t === "workspace") return "/companies";
  if (t === "workspace_settings") return "/settings";
  if (t === "projects") return "/projects";
  if (t === "tasks") return "/tasks";
  if (t === "document_metadata") return "/documents";
  if (t === "recurring_schedules") return "/recurring";
  if (t === "reminders") return "/notifications?tab=reminders";
  if (t === "budgets") return `/budgets/${entityId}`;
  if (t === "approval_requests") return `/approvals/${entityId}`;
  if (t === "approval_policies") return "/settings?tab=approvals";
  return null;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const AUDIT_MODULE_ENTITY_TYPES: Record<AuditModuleKey, readonly string[]> = {
  finance: [
    "transaction",
    "payment_obligations",
    "recurring_schedules",
    "budgets",
    "approval_requests",
    "approval_policies",
  ],
  people: ["people", "person_workspace_links"],
  upi: ["person_upi_accounts"],
  projects: ["projects", "project_person_links"],
  workspace: ["workspace", "workspace_settings"],
  documents: ["document_metadata"],
  leads: ["leads", "lead_activities"],
  tasks: ["tasks"],
  reminders: ["reminders"],
  other: ["other"],
};

export interface AuditQueryFilterResolution {
  ok: boolean;
  errorMessage?: string;
  targetWorkspaceIds: string[];
  entityTypes: readonly string[] | null;
  actionLikePattern: string | null;
  actionPatterns?: string[];
  actorUserId: string | null;
  fromIso: string | null;
  toIso: string | null;
  safePageSize: number;
  safePage: number;
}

/**
 * Validates and authorizes workspace scope, actor filter permissions,
 * module entity mapping, date bounds, and pagination bounds server-side.
 */
function parseStrictCalendarIso(
  raw: string,
  endOfDay: boolean,
): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(
    Date.UTC(
      year,
      month - 1,
      day,
      endOfDay ? 23 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 999 : 0,
    ),
  );
  // Reject calendar rollovers such as 2026-02-31
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return d.toISOString();
}

export function resolveAuditQueryFilters({
  scopedWorkspaceIds,
  selectedWorkspaceId = "all",
  moduleFilter = "all",
  actionKind = "all",
  actorUserId = "all",
  currentUserId,
  hasPrivilegedActorView,
  fromDate = "",
  toDate = "",
  page = 1,
  pageSize = 25,
}: {
  scopedWorkspaceIds: readonly string[];
  selectedWorkspaceId?: string;
  moduleFilter?: AuditModuleKey | "all";
  actionKind?: AuditActionKind | "all";
  actorUserId?: string;
  currentUserId: string;
  hasPrivilegedActorView: boolean;
  fromDate?: string;
  toDate?: string;
  page?: number;
  pageSize?: number;
}): AuditQueryFilterResolution {
  const safePageSize = Math.min(50, Math.max(10, Math.floor(pageSize)));
  const safePage = Math.max(1, Math.floor(page));

  let targetWorkspaceIds = [...scopedWorkspaceIds];
  if (selectedWorkspaceId && selectedWorkspaceId !== "all") {
    if (!scopedWorkspaceIds.includes(selectedWorkspaceId)) {
      return {
        ok: false,
        errorMessage: "Selected workspace is outside your authorized scope.",
        targetWorkspaceIds: [],
        entityTypes: null,
        actionLikePattern: null,
        actorUserId: null,
        fromIso: null,
        toIso: null,
        safePageSize,
        safePage,
      };
    }
    targetWorkspaceIds = [selectedWorkspaceId];
  }

  let validatedActor: string | null = null;
  const actorTrimmed = actorUserId.trim();
  if (actorTrimmed && actorTrimmed !== "all") {
    if (!UUID_RE.test(actorTrimmed)) {
      return {
        ok: false,
        errorMessage: "Invalid user filter identifier.",
        targetWorkspaceIds: [],
        entityTypes: null,
        actionLikePattern: null,
        actorUserId: null,
        fromIso: null,
        toIso: null,
        safePageSize,
        safePage,
      };
    }
    if (!hasPrivilegedActorView && actorTrimmed !== currentUserId) {
      return {
        ok: false,
        errorMessage:
          "Filtering audit events by other users requires owner or admin permissions.",
        targetWorkspaceIds: [],
        entityTypes: null,
        actionLikePattern: null,
        actorUserId: null,
        fromIso: null,
        toIso: null,
        safePageSize,
        safePage,
      };
    }
    validatedActor = actorTrimmed;
  }

  let actionLikePattern: string | null = null;
  let actionPatterns: string[] = [];
  if (actionKind === "create") {
    actionLikePattern = "%.created";
    actionPatterns = ["%.created", "%.submitted", "%.occurrence_generated"];
  } else if (actionKind === "update") {
    actionLikePattern = "%.updated";
    actionPatterns = [
      "%.updated",
      "%.approved",
      "%.step_approved",
      "%.paused",
      "%.resumed",
      "%.completed",
      "%.cancelled",
    ];
  } else if (actionKind === "delete") {
    actionLikePattern = "%.deleted";
    actionPatterns = ["%.deleted", "%.soft_deleted", "%.rejected"];
  } else if (actionKind === "restore") {
    actionLikePattern = "%.restored";
    actionPatterns = ["%.restored"];
  }

  let fromIso = fromDate.trim()
    ? parseStrictCalendarIso(fromDate, false)
    : null;
  let toIso = toDate.trim() ? parseStrictCalendarIso(toDate, true) : null;

  if (fromIso && toIso && fromIso > toIso) {
    const startCal = parseStrictCalendarIso(toDate, false);
    const endCal = parseStrictCalendarIso(fromDate, true);
    fromIso = startCal;
    toIso = endCal;
  }

  return {
    ok: true,
    targetWorkspaceIds,
    entityTypes:
      moduleFilter !== "all" ? AUDIT_MODULE_ENTITY_TYPES[moduleFilter] : null,
    actionLikePattern,
    actionPatterns,
    actorUserId: validatedActor,
    fromIso,
    toIso,
    safePageSize,
    safePage,
  };
}

export function normalizeAuditRecord({
  action,
  entityType,
  entityId,
  actorUserId,
  currentUserId,
  currentUserName,
  metadata,
}: {
  action: string;
  entityType: string;
  entityId: string | null;
  actorUserId: string | null;
  currentUserId?: string | null;
  currentUserName?: string | null;
  metadata: Record<string, unknown> | null | undefined;
}): NormalizedAuditFields {
  const raw = metadata ?? {};
  const moduleKey = resolveAuditModuleKey(entityType);
  const actionKind = resolveAuditActionKind(action, raw);
  const actionLabel = formatActionLabel(action, moduleKey, raw);
  const changes = extractAuditChanges(raw);
  const safeMetadata = sanitizeAuditMetadata(raw);

  const rawActorName =
    typeof raw.actor_name === "string" && raw.actor_name.trim()
      ? raw.actor_name.trim()
      : null;

  let actorDisplayName = "System";
  if (rawActorName) {
    actorDisplayName = rawActorName;
  } else if (actorUserId && currentUserId && actorUserId === currentUserId) {
    actorDisplayName = currentUserName?.trim() || "You";
  } else if (actorUserId) {
    actorDisplayName = `User ${actorUserId.slice(0, 8)}`;
  }

  const entityName =
    formatScalarValue(raw.entity_name) ??
    formatScalarValue(raw.purpose) ??
    formatScalarValue(raw.label) ??
    formatScalarValue(raw.new_name) ??
    formatScalarValue(raw.name) ??
    formatScalarValue(raw.upi_id) ??
    formatScalarValue(raw.file_name) ??
    null;

  let summary = actionLabel;
  if (entityName) {
    summary = `${actionLabel}: ${entityName}`;
  }
  if (
    moduleKey === "finance" &&
    typeof raw.amount === "number" &&
    actionKind !== "update"
  ) {
    const formattedAmt = new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: "INR",
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    }).format(raw.amount);
    summary = entityName
      ? `${actionLabel} — ${entityName} (${formattedAmt})`
      : `${actionLabel} (${formattedAmt})`;
  } else if (changes.length > 0) {
    const fieldNames = changes.map((c) => c.label).slice(0, 3).join(", ");
    summary = `${actionLabel}${entityName ? ` (${entityName})` : ""} · Changed: ${fieldNames}${changes.length > 3 ? ` +${changes.length - 3}` : ""}`;
  }

  return {
    actorUserId,
    actorDisplayName,
    moduleKey,
    moduleLabel: MODULE_LABELS[moduleKey],
    actionKind,
    actionLabel,
    entityName,
    summary,
    source: typeof raw.source === "string" ? raw.source : null,
    changes,
    safeMetadata,
    href: resolveAuditEntityHref(entityType, entityId, actionKind, raw),
  };
}
