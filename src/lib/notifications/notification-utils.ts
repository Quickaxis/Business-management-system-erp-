export type NotificationCategory =
  | "finance"
  | "recurring"
  | "operations"
  | "reminder"
  | "approval";

export type NotificationEventType =
  | "payment_upcoming"
  | "payment_overdue"
  | "pending_transaction_stale"
  | "recurring_upcoming"
  | "recurring_due"
  | "recurring_generated"
  | "recurring_failed"
  | "task_due"
  | "task_overdue"
  | "lead_followup_due"
  | "lead_followup_overdue"
  | "reminder_due"
  | "reminder_overdue"
  | "budget_threshold"
  | "budget_exceeded"
  | "approval_pending"
  | "approval_step_needed"
  | "approval_approved"
  | "approval_rejected"
  | "approval_cancelled";

export type NotificationSeverity = "info" | "warning" | "critical" | "success";

export type NotificationEntityType =
  | "transaction"
  | "payment_obligation"
  | "recurring_schedule"
  | "reminder"
  | "task"
  | "lead"
  | "person"
  | "project"
  | "budget"
  | "approval_request";

export type ReminderPriority = "low" | "medium" | "high";
export type ReminderStatus = "pending" | "completed" | "dismissed";
export type ReminderLinkableEntityType =
  | "transaction"
  | "payment_obligation"
  | "recurring_schedule"
  | "person"
  | "lead"
  | "project"
  | "task";

export const NOTIFICATION_CATEGORY_LABELS: Record<NotificationCategory, string> = {
  finance: "Finance",
  recurring: "Recurring",
  operations: "Operations",
  reminder: "Reminders",
  approval: "Approvals",
};

export const NOTIFICATION_EVENT_LABELS: Record<NotificationEventType, string> = {
  payment_upcoming: "Upcoming Payment",
  payment_overdue: "Overdue Payment",
  pending_transaction_stale: "Pending Settlement",
  recurring_upcoming: "Upcoming Recurring",
  recurring_due: "Recurring Due",
  recurring_generated: "Recurring Generated",
  recurring_failed: "Recurring Missed / Failed",
  task_due: "Task Due",
  task_overdue: "Overdue Task",
  lead_followup_due: "Follow-up Due",
  lead_followup_overdue: "Overdue Follow-up",
  reminder_due: "Reminder Due",
  reminder_overdue: "Overdue Reminder",
  budget_threshold: "Budget Threshold",
  budget_exceeded: "Budget Exceeded",
  approval_pending: "Approval Needed",
  approval_step_needed: "Further Approval Needed",
  approval_approved: "Request Approved",
  approval_rejected: "Request Rejected",
  approval_cancelled: "Request Cancelled",
};

export const REMINDER_ENTITY_TYPE_LABELS: Record<
  ReminderLinkableEntityType,
  string
> = {
  transaction: "Transaction",
  payment_obligation: "Receivable / Payable",
  recurring_schedule: "Recurring Schedule",
  person: "Person / Contact",
  lead: "Lead",
  project: "Project",
  task: "Task",
};

const STRICT_YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const STRICT_HM_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

/**
 * Converts a YYYY-MM-DD calendar date and optional HH:MM wall-clock time in IST (+05:30)
 * into a deterministic UTC ISO timestamp, rejecting impossible dates cleanly.
 */
export function computeReminderDueAtIso(
  dueDateYmd: string,
  dueTimeHm?: string | null,
): string | null {
  const dm = STRICT_YMD_RE.exec(dueDateYmd.trim());
  if (!dm) return null;
  const year = Number(dm[1]);
  const month = Number(dm[2]);
  const day = Number(dm[3]);

  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  let hour = 9;
  let minute = 0;
  let second = 0;
  if (dueTimeHm && dueTimeHm.trim().length > 0) {
    const tm = STRICT_HM_RE.exec(dueTimeHm.trim());
    if (!tm) return null;
    hour = Number(tm[1]);
    minute = Number(tm[2]);
    second = tm[3] ? Number(tm[3]) : 0;
  }

  // IST is UTC+05:30 permanently (no DST)
  const utcMs = Date.UTC(year, month - 1, day, hour - 5, minute - 30, second, 0);
  return new Date(utcMs).toISOString();
}

export function formatReminderIstSchedule(
  dueDateYmd: string,
  dueTime?: string | null,
): string {
  const cleanTime = dueTime ? dueTime.slice(0, 5) : null;
  return cleanTime ? `${dueDateYmd} at ${cleanTime} IST` : dueDateYmd;
}

export function evaluateReminderDueState({
  status,
  dueDate,
  dueTime,
  dueAtIso,
  now = new Date(),
  todayIstYmd,
}: {
  status: ReminderStatus;
  dueDate: string;
  dueTime?: string | null;
  dueAtIso?: string;
  now?: Date;
  todayIstYmd: string;
}): "completed" | "dismissed" | "overdue" | "due_today" | "upcoming" {
  if (status === "completed") return "completed";
  if (status === "dismissed") return "dismissed";

  if (dueDate < todayIstYmd) return "overdue";
  if (dueDate > todayIstYmd) return "upcoming";

  if (dueTime && dueAtIso) {
    const dueMs = new Date(dueAtIso).getTime();
    if (!Number.isNaN(dueMs) && dueMs < now.getTime()) {
      return "overdue";
    }
  }
  return "due_today";
}

export function classifyRecurringNotificationState({
  status,
  executionMode,
  nextRunDate,
  todayIstYmd,
  upcomingWindowDays = 3,
}: {
  status: string;
  executionMode: "auto" | "review";
  nextRunDate: string | null;
  todayIstYmd: string;
  upcomingWindowDays?: number;
}): "recurring_failed" | "recurring_due" | "recurring_upcoming" | null {
  if (status !== "active" || !nextRunDate) return null;

  if (executionMode === "auto" && nextRunDate < todayIstYmd) {
    return "recurring_failed";
  }
  if (nextRunDate <= todayIstYmd) {
    return "recurring_due";
  }

  const base = new Date(`${todayIstYmd}T00:00:00.000Z`);
  base.setUTCDate(base.getUTCDate() + Math.max(0, upcomingWindowDays));
  const windowMaxYmd = base.toISOString().slice(0, 10);
  if (nextRunDate <= windowMaxYmd) {
    return "recurring_upcoming";
  }

  return null;
}

export function buildNotificationDedupeKey(
  eventType:
    | "obligation_upcoming"
    | "obligation_overdue"
    | "tx_pending"
    | "recurring_upcoming"
    | "recurring_due"
    | "recurring_generated"
    | "recurring_failed"
    | "task_due"
    | "task_overdue"
    | "lead_followup_due"
    | "lead_followup_overdue"
    | "reminder_due"
    | "reminder_overdue",
  entityId: string,
  calendarYmd: string,
): string {
  return `${eventType}:${entityId}:${calendarYmd}`;
}

export function sanitizeInternalActionHref(raw: string | null | undefined): string {
  if (!raw || typeof raw !== "string") return "/notifications";
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return "/notifications";
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 32 || code === 127) {
      return "/notifications";
    }
  }
  return trimmed;
}

export function resolveReminderActionHref(
  entityType: ReminderLinkableEntityType | null,
  entityId: string | null,
): string {
  if (!entityType || !entityId) return "/notifications?tab=reminders";
  switch (entityType) {
    case "transaction":
      return `/money/${entityId}`;
    case "person":
      return `/people/${entityId}`;
    case "lead":
      return `/leads/${entityId}`;
    case "recurring_schedule":
      return "/recurring";
    case "payment_obligation":
      return "/money?tab=receivables";
    case "project":
      return "/projects";
    case "task":
      return "/tasks";
  }
}

const SEVERITY_RANK: Record<NotificationSeverity, number> = {
  critical: 0,
  warning: 1,
  info: 2,
  success: 3,
};

/**
 * Prioritizes unread critical/warning alerts first while preserving strict chronological order
 * inside each bucket to prevent unread important alerts from being buried under info spam.
 */
export function sortNotificationsByPriority<
  T extends {
    isRead: boolean;
    severity: NotificationSeverity;
    createdAt: string;
  },
>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.isRead !== b.isRead) return a.isRead ? 1 : -1;
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (!a.isRead && sevDiff !== 0) return sevDiff;
    return b.createdAt.localeCompare(a.createdAt);
  });
}

/**
 * Verifies requested workspace scope strictly against caller's authorized workspaces.
 */
export function resolveAuthorizedNotificationScopes(
  authorizedWorkspaceIds: readonly string[],
  requestedWorkspaceIds?: readonly string[] | null,
): { ok: boolean; targetWorkspaceIds: string[]; errorMessage?: string } {
  const allowedSet = new Set(authorizedWorkspaceIds);
  if (!requestedWorkspaceIds || requestedWorkspaceIds.length === 0) {
    return {
      ok: true,
      targetWorkspaceIds: [...authorizedWorkspaceIds],
    };
  }

  for (const id of requestedWorkspaceIds) {
    if (!allowedSet.has(id)) {
      return {
        ok: false,
        targetWorkspaceIds: [],
        errorMessage: "Requested workspace scope is not authorized for your account.",
      };
    }
  }

  return {
    ok: true,
    targetWorkspaceIds: [...new Set(requestedWorkspaceIds)],
  };
}
