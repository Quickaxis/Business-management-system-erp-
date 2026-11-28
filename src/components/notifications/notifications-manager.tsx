"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertCircle,
  AlarmClock,
  Bell,
  CalendarClock,
  CheckCheck,
  CheckCircle2,
  ExternalLink,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  BackgroundSyncBanner,
  ModuleCacheSync,
  useCachedModuleSnapshot,
} from "@/components/cache/module-cache-bridge";
import { SchemaPendingNotice } from "@/components/feedback/schema-pending-notice";
import {
  EmptyState,
  InlineRoutePendingState,
} from "@/components/feedback/status-states";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useWorkspace } from "@/context/workspace-context";
import {
  createReminderAction,
  deleteNotificationAction,
  markAllNotificationsReadAction,
  markNotificationReadAction,
  setReminderStatusAction,
  syncMyNotificationsAction,
  updateReminderAction,
} from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import type { NotificationsCenterPageData } from "@/lib/data/business-queries";
import { getTodayIstYmd } from "@/lib/finance/recurring";
import {
  evaluateReminderDueState,
  formatReminderIstSchedule,
  NOTIFICATION_CATEGORY_LABELS,
  NOTIFICATION_EVENT_LABELS,
  REMINDER_ENTITY_TYPE_LABELS,
  resolveReminderActionHref,
  type NotificationCategory,
  type NotificationSeverity,
  type ReminderLinkableEntityType,
  type ReminderPriority,
  type ReminderStatus,
} from "@/lib/notifications/notification-utils";
import {
  MODULE_ICON_TONES,
  SELECT_CONTROL_CLASS,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import type { NotificationRecord, ReminderRecord } from "@/types/workspace";

const CATEGORY_OPTIONS: { value: NotificationCategory | "all"; label: string }[] = [
  { value: "all", label: "All Categories" },
  { value: "approval", label: "Approvals" },
  { value: "finance", label: "Finance" },
  { value: "recurring", label: "Recurring" },
  { value: "operations", label: "Operations" },
  { value: "reminder", label: "Reminders" },
];

const REMINDER_STATUS_FILTERS: { value: ReminderStatus | "all"; label: string }[] = [
  { value: "pending", label: "Pending" },
  { value: "completed", label: "Completed" },
  { value: "dismissed", label: "Dismissed" },
  { value: "all", label: "All" },
];

function getSeverityBadgeVariant(
  severity: NotificationSeverity,
): NonNullable<BadgeProps["variant"]> {
  if (severity === "critical") return "negative";
  if (severity === "warning") return "warning";
  if (severity === "success") return "positive";
  return "info";
}

function getPriorityBadgeVariant(
  priority: ReminderPriority,
): NonNullable<BadgeProps["variant"]> {
  if (priority === "high") return "negative";
  if (priority === "low") return "neutral";
  return "yellow";
}

function formatNotifTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

export function NotificationsManager({
  initialData,
  schemaPending,
  errorMessage,
}: {
  initialData: NotificationsCenterPageData;
  schemaPending: boolean;
  errorMessage?: string;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { workspaces, activeWorkspace, scopedWorkspaceIds } = useWorkspace();

  const initialTabParam = searchParams.get("tab");
  const initialNewParam = searchParams.get("new") === "1";

  const [activeTab, setActiveTab] = React.useState<"notifications" | "reminders">(
    initialTabParam === "reminders" || initialNewParam
      ? "reminders"
      : "notifications",
  );
  const [trackedInitialData, setTrackedInitialData] = React.useState(initialData);
  const [notifications, setNotifications] = React.useState<NotificationRecord[]>(
    initialData.notifications,
  );
  const [reminders, setReminders] = React.useState<ReminderRecord[]>(
    initialData.reminders,
  );

  if (trackedInitialData !== initialData) {
    setTrackedInitialData(initialData);
    setNotifications(initialData.notifications);
    setReminders(initialData.reminders);
  }

  // Filters
  const [categoryFilter, setCategoryFilter] = React.useState<
    NotificationCategory | "all"
  >("all");
  const [unreadOnly, setUnreadOnly] = React.useState(false);
  const [notifSearch, setNotifSearch] = React.useState("");

  const [reminderStatusFilter, setReminderStatusFilter] = React.useState<
    ReminderStatus | "all"
  >("pending");
  const [reminderSearch, setReminderSearch] = React.useState("");

  const [busyActionId, setBusyActionId] = React.useState<string | null>(null);
  const [syncing, setSyncing] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Reminder create/edit modal state
  const writableWorkspaces = React.useMemo(
    () => workspaces.filter((w) => w.kind !== "consolidated"),
    [workspaces],
  );
  const defaultWorkspaceId =
    activeWorkspace.kind !== "consolidated"
      ? activeWorkspace.id
      : writableWorkspaces[0]?.id ?? "";

  const [modalOpen, setModalOpen] = React.useState(initialNewParam);
  const [editingReminder, setEditingReminder] =
    React.useState<ReminderRecord | null>(null);
  const [formWorkspaceId, setFormWorkspaceId] = React.useState(defaultWorkspaceId);
  const [formTitle, setFormTitle] = React.useState("");
  const [formDescription, setFormDescription] = React.useState("");
  const [formDueDate, setFormDueDate] = React.useState(() => getTodayIstYmd());
  const [formDueTime, setFormDueTime] = React.useState("");
  const [formPriority, setFormPriority] =
    React.useState<ReminderPriority>("medium");
  const [formEntityType, setFormEntityType] = React.useState<
    ReminderLinkableEntityType | ""
  >("");
  const [formEntityId, setFormEntityId] = React.useState("");
  const [formError, setFormError] = React.useState<string | null>(null);
  const [savingForm, setSavingForm] = React.useState(false);

  const todayIst = getTodayIstYmd();

  function notifyHeaderAndCaches() {
    invalidateModulesForDomain("notification");
    invalidateModulesForDomain("reminder");
    window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
  }

  function openNewReminderModal() {
    setEditingReminder(null);
    setFormWorkspaceId(defaultWorkspaceId);
    setFormTitle("");
    setFormDescription("");
    setFormDueDate(getTodayIstYmd());
    setFormDueTime("");
    setFormPriority("medium");
    setFormEntityType("");
    setFormEntityId("");
    setFormError(null);
    setModalOpen(true);
  }

  function openEditReminderModal(r: ReminderRecord) {
    setEditingReminder(r);
    setFormWorkspaceId(r.workspaceId);
    setFormTitle(r.title);
    setFormDescription(r.description ?? "");
    setFormDueDate(r.dueDate);
    setFormDueTime(r.dueTime ?? "");
    setFormPriority(r.priority);
    setFormEntityType(r.entityType ?? "");
    setFormEntityId(r.entityId ?? "");
    setFormError(null);
    setModalOpen(true);
  }

  const scopedEntityOptions = React.useMemo(() => {
    const wsId = formWorkspaceId;
    const ent = initialData.linkableEntities;
    switch (formEntityType) {
      case "transaction":
        return ent.transactions.filter((x) => x.workspaceId === wsId);
      case "payment_obligation":
        return ent.obligations.filter((x) => x.workspaceId === wsId);
      case "recurring_schedule":
        return ent.recurringSchedules.filter((x) => x.workspaceId === wsId);
      case "person":
        return ent.people.filter((x) => x.workspaceId === wsId);
      case "lead":
        return ent.leads.filter((x) => x.workspaceId === wsId);
      case "project":
        return ent.projects.filter((x) => x.workspaceId === wsId);
      case "task":
        return ent.tasks.filter((x) => x.workspaceId === wsId);
      default:
        return [];
    }
  }, [formEntityType, formWorkspaceId, initialData.linkableEntities]);

  const filteredNotifications = React.useMemo(() => {
    const q = notifSearch.trim().toLowerCase();
    return notifications.filter((n) => {
      if (categoryFilter !== "all" && n.category !== categoryFilter) return false;
      if (unreadOnly && n.isRead) return false;
      if (!q) return true;
      return (
        n.title.toLowerCase().includes(q) ||
        (n.body ?? "").toLowerCase().includes(q) ||
        n.workspaceName.toLowerCase().includes(q)
      );
    });
  }, [notifications, categoryFilter, unreadOnly, notifSearch]);

  const filteredReminders = React.useMemo(() => {
    const q = reminderSearch.trim().toLowerCase();
    return reminders.filter((r) => {
      if (reminderStatusFilter !== "all" && r.status !== reminderStatusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        r.title.toLowerCase().includes(q) ||
        (r.description ?? "").toLowerCase().includes(q) ||
        (r.entityLabel ?? "").toLowerCase().includes(q) ||
        r.workspaceName.toLowerCase().includes(q)
      );
    });
  }, [reminders, reminderStatusFilter, reminderSearch]);

  const unreadCount = notifications.filter((n) => !n.isRead).length;
  const pendingReminderCount = reminders.filter((r) => r.status === "pending").length;
  const overdueReminderCount = reminders.filter(
    (r) =>
      evaluateReminderDueState({
        status: r.status,
        dueDate: r.dueDate,
        dueTime: r.dueTime,
        dueAtIso: r.dueAt,
        todayIstYmd: todayIst,
      }) === "overdue",
  ).length;

  async function handleSyncNotifications() {
    setSyncing(true);
    setFeedback(null);
    const res = await syncMyNotificationsAction(scopedWorkspaceIds);
    setSyncing(false);
    if (res.status === "error") {
      setFeedback({ type: "error", text: res.message ?? "Sync failed." });
      return;
    }
    setFeedback({
      type: "success",
      text: res.message ?? "Notifications synced.",
    });
    notifyHeaderAndCaches();
    router.refresh();
  }

  async function handleToggleRead(item: NotificationRecord) {
    const nextRead = !item.isRead;
    setBusyActionId(item.id);
    setNotifications((prev) =>
      prev.map((n) => (n.id === item.id ? { ...n, isRead: nextRead } : n)),
    );
    const res = await markNotificationReadAction({
      notificationId: item.id,
      isRead: nextRead,
    });
    setBusyActionId(null);
    if (res.status === "error") {
      setFeedback({ type: "error", text: res.message ?? "Failed to update." });
      router.refresh();
      return;
    }
    notifyHeaderAndCaches();
  }

  async function handleMarkAllRead() {
    setSyncing(true);
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    const res = await markAllNotificationsReadAction({
      workspaceIds: scopedWorkspaceIds,
    });
    setSyncing(false);
    if (res.status === "error") {
      setFeedback({ type: "error", text: res.message ?? "Failed to mark all read." });
      router.refresh();
      return;
    }
    setFeedback({
      type: "success",
      text: res.message ?? "All notifications marked as read.",
    });
    notifyHeaderAndCaches();
  }

  async function handleDeleteNotification(notificationId: string) {
    setBusyActionId(notificationId);
    const prev = notifications;
    setNotifications((curr) => curr.filter((n) => n.id !== notificationId));
    const res = await deleteNotificationAction({ notificationId });
    setBusyActionId(null);
    if (res.status === "error") {
      setNotifications(prev);
      setFeedback({
        type: "error",
        text: res.message ?? "Failed to delete notification.",
      });
      return;
    }
    notifyHeaderAndCaches();
  }

  async function handleReminderStatus(
    reminder: ReminderRecord,
    nextStatus: ReminderStatus,
  ) {
    setBusyActionId(reminder.id);
    const res = await setReminderStatusAction({
      reminderId: reminder.id,
      workspaceId: reminder.workspaceId,
      status: nextStatus,
    });
    setBusyActionId(null);
    if (res.status === "error") {
      setFeedback({
        type: "error",
        text: res.message ?? "Unable to update reminder.",
      });
      return;
    }
    setReminders((prev) =>
      prev.map((r) =>
        r.id === reminder.id ? { ...r, status: nextStatus } : r,
      ),
    );
    setFeedback({
      type: "success",
      text: res.message ?? "Reminder updated.",
    });
    notifyHeaderAndCaches();
    router.refresh();
  }

  async function handleSaveReminder(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setSavingForm(true);

    const payload = {
      workspaceId: formWorkspaceId,
      title: formTitle,
      description: formDescription,
      dueDate: formDueDate,
      dueTime: formDueTime,
      priority: formPriority,
      entityType: formEntityType || null,
      entityId: formEntityId || null,
    };

    const res = editingReminder
      ? await updateReminderAction({
          ...payload,
          reminderId: editingReminder.id,
        })
      : await createReminderAction(payload);

    setSavingForm(false);
    if (res.status === "error") {
      setFormError(res.message ?? "Unable to save reminder.");
      return;
    }

    setModalOpen(false);
    setActiveTab("reminders");
    setFeedback({
      type: "success",
      text: res.message ?? "Reminder saved.",
    });
    notifyHeaderAndCaches();
    router.refresh();
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <section className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex items-start gap-3">
          <span
            className={cn(
              "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border",
              MODULE_ICON_TONES.notifications,
            )}
          >
            <Bell className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
              Notifications & Reminders
            </h1>
            <p className="text-xs sm:text-sm text-[var(--muted-foreground)]">
              Stay ahead of upcoming payments, recurring schedules, operational tasks, and custom reminders.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={syncing || schemaPending}
            onClick={() => void handleSyncNotifications()}
          >
            <RefreshCw
              className={cn("h-3.5 w-3.5", syncing && "animate-spin")}
            />
            Sync Alerts
          </Button>
          {unreadCount > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={syncing || schemaPending}
              onClick={() => void handleMarkAllRead()}
            >
              <CheckCheck className="h-3.5 w-3.5" />
              Mark All Read
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            disabled={schemaPending || writableWorkspaces.length === 0}
            onClick={openNewReminderModal}
          >
            <Plus className="h-3.5 w-3.5 text-[var(--sidebar-accent)]" />
            New Reminder
          </Button>
        </div>
      </section>

      {(schemaPending || errorMessage) && (
        <SchemaPendingNotice
          moduleName="Notifications & Reminders"
          schemaPending={schemaPending}
          errorMessage={errorMessage}
          onRetry={() => router.refresh()}
        />
      )}

      {feedback && (
        <div
          role="status"
          className={cn(
            "flex items-center justify-between gap-3 rounded-[12px] border px-4 py-2.5 text-xs",
            feedback.type === "error"
              ? "border-[var(--money-out-border)] bg-[var(--money-out-bg)] text-[var(--money-out-text)]"
              : "border-[var(--money-in-border)] bg-[var(--money-in-bg)] text-[var(--money-in-text)]",
          )}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-[11px] font-semibold underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Summary Cards */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Card className="p-3.5">
          <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
            Unread Notifications
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-xl font-semibold tabular-nums text-[var(--foreground)]">
              {unreadCount}
            </span>
            <span className="text-[11px] text-[var(--muted-foreground)]">
              of {notifications.length} active
            </span>
          </div>
        </Card>
        <Card className="p-3.5">
          <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
            Pending Reminders
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-xl font-semibold tabular-nums text-[var(--foreground)]">
              {pendingReminderCount}
            </span>
            <span className="text-[11px] text-[var(--muted-foreground)]">
              scheduled
            </span>
          </div>
        </Card>
        <Card className="col-span-2 sm:col-span-1 p-3.5">
          <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
            Overdue Reminders
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span
              className={cn(
                "text-xl font-semibold tabular-nums",
                overdueReminderCount > 0
                  ? "text-[var(--money-out-text)]"
                  : "text-[var(--foreground)]",
              )}
            >
              {overdueReminderCount}
            </span>
            <span className="text-[11px] text-[var(--muted-foreground)]">
              need action
            </span>
          </div>
        </Card>
      </section>

      {/* Main Switcher Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-3">
        <div className="inline-flex rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-1">
          <button
            type="button"
            onClick={() => setActiveTab("notifications")}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer",
              activeTab === "notifications"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
            )}
          >
            <Bell className="h-3.5 w-3.5" />
            Notification Feed
            {unreadCount > 0 && (
              <Badge variant="pink" className="h-4 px-1.5 text-[10px]">
                {unreadCount}
              </Badge>
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("reminders")}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer",
              activeTab === "reminders"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
            )}
          >
            <AlarmClock className="h-3.5 w-3.5" />
            My Reminders
            {pendingReminderCount > 0 && (
              <Badge variant="yellow" className="h-4 px-1.5 text-[10px]">
                {pendingReminderCount}
              </Badge>
            )}
          </button>
        </div>

        {/* Filter Bar */}
        {activeTab === "notifications" ? (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-[210px]">
              <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-[var(--muted-foreground)]" />
              <Input
                value={notifSearch}
                onChange={(e) => setNotifSearch(e.target.value)}
                placeholder="Search notifications..."
                className="h-9 pl-8 text-xs"
              />
            </div>
            <select
              value={categoryFilter}
              onChange={(e) =>
                setCategoryFilter(
                  e.target.value as NotificationCategory | "all",
                )
              }
              className={SELECT_CONTROL_CLASS + " w-auto min-w-[140px]"}
              aria-label="Filter by notification category"
            >
              {CATEGORY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setUnreadOnly((v) => !v)}
              className={cn(
                "h-9 rounded-[10px] border px-3 text-xs font-medium transition-colors cursor-pointer",
                unreadOnly
                  ? "border-[var(--primary)] bg-[#FCEBF3] text-[var(--foreground)]"
                  : "border-[var(--border-strong)] bg-[var(--surface)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
              )}
            >
              Unread Only
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-[210px]">
              <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-[var(--muted-foreground)]" />
              <Input
                value={reminderSearch}
                onChange={(e) => setReminderSearch(e.target.value)}
                placeholder="Search reminders..."
                className="h-9 pl-8 text-xs"
              />
            </div>
            <div className="inline-flex rounded-[10px] border border-[var(--border)] bg-[var(--surface)] p-0.5">
              {REMINDER_STATUS_FILTERS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setReminderStatusFilter(opt.value)}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
                    reminderStatusFilter === opt.value
                      ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                      : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Content */}
      {activeTab === "notifications" ? (
        filteredNotifications.length === 0 ? (
          <EmptyState
            icon={<Bell className="h-5 w-5" />}
            title={
              unreadOnly
                ? "No unread notifications"
                : "No notifications in this scope"
            }
            description="Upcoming payment obligations, recurring schedules, tasks, lead callbacks, and due reminders will appear here automatically."
            actionLabel="Check for Due Alerts"
            onAction={() => void handleSyncNotifications()}
          />
        ) : (
          <div className="space-y-2.5">
            {filteredNotifications.map((item) => (
              <Card
                key={item.id}
                className={cn(
                  "p-3.5 sm:p-4 transition-colors",
                  !item.isRead &&
                    "border-[var(--border-strong)] bg-[var(--surface)] shadow-xs",
                  item.isRead && "opacity-85",
                )}
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {!item.isRead && (
                        <span
                          className="h-2 w-2 rounded-full bg-[var(--money-out-accent)]"
                          aria-label="Unread"
                        />
                      )}
                      <Badge
                        variant={getSeverityBadgeVariant(item.severity)}
                        className="text-[10px]"
                      >
                        {NOTIFICATION_EVENT_LABELS[item.eventType] ??
                          item.eventType}
                      </Badge>
                      <Badge variant="neutral" className="text-[10px]">
                        {NOTIFICATION_CATEGORY_LABELS[item.category]}
                      </Badge>
                      <span className="text-[11px] font-medium text-[var(--muted-foreground)]">
                        {item.workspaceName}
                      </span>
                    </div>

                    <Link
                      href={item.actionHref}
                      onClick={() => {
                        if (!item.isRead) {
                          void markNotificationReadAction({
                            notificationId: item.id,
                            isRead: true,
                          }).then(() => notifyHeaderAndCaches());
                        }
                      }}
                      className="block text-sm font-semibold text-[var(--foreground)] hover:underline"
                    >
                      {item.title}
                    </Link>

                    {item.body && (
                      <p className="text-xs text-[var(--muted-foreground)]">
                        {item.body}
                      </p>
                    )}

                    <div className="text-[11px] text-[var(--muted-foreground)]">
                      {formatNotifTimestamp(item.createdAt)}
                      {item.dueDate ? ` · Due ${item.dueDate}` : ""}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <Link
                      href={item.actionHref}
                      onClick={() => {
                        if (!item.isRead) {
                          void markNotificationReadAction({
                            notificationId: item.id,
                            isRead: true,
                          }).then(() => notifyHeaderAndCaches());
                        }
                      }}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--surface-hover)]"
                    >
                      <ExternalLink className="h-3 w-3" />
                      Open
                    </Link>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busyActionId === item.id}
                      onClick={() => void handleToggleRead(item)}
                      className="h-8 text-xs"
                    >
                      {item.isRead ? "Mark Unread" : "Mark Read"}
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      disabled={busyActionId === item.id}
                      onClick={() => void handleDeleteNotification(item.id)}
                      aria-label="Delete notification"
                      title="Delete notification"
                      className="h-8 w-8 text-[var(--money-out-text)] hover:bg-[var(--money-out-bg)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        )
      ) : filteredReminders.length === 0 ? (
        <EmptyState
          icon={<AlarmClock className="h-5 w-5" />}
          title="No reminders match this filter"
          description="Create personal or company reminders linked to payments, people, recurring schedules, leads, or projects."
          actionLabel={
            !schemaPending && writableWorkspaces.length > 0
              ? "Create Reminder"
              : undefined
          }
          onAction={
            !schemaPending && writableWorkspaces.length > 0
              ? openNewReminderModal
              : undefined
          }
        />
      ) : (
        <div className="space-y-2.5">
          {filteredReminders.map((rem) => {
            const dueState = evaluateReminderDueState({
              status: rem.status,
              dueDate: rem.dueDate,
              dueTime: rem.dueTime,
              dueAtIso: rem.dueAt,
              todayIstYmd: todayIst,
            });
            const linkedHref = resolveReminderActionHref(
              rem.entityType,
              rem.entityId,
            );

            return (
              <Card key={rem.id} className="p-3.5 sm:p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant={getPriorityBadgeVariant(rem.priority)}
                        className="text-[10px] uppercase"
                      >
                        {rem.priority}
                      </Badge>
                      {dueState === "overdue" && (
                        <Badge variant="negative" className="text-[10px]">
                          <AlertCircle className="h-2.5 w-2.5" />
                          Overdue
                        </Badge>
                      )}
                      {dueState === "due_today" && (
                        <Badge variant="warning" className="text-[10px]">
                          Due Today
                        </Badge>
                      )}
                      {rem.status === "completed" && (
                        <Badge variant="positive" className="text-[10px]">
                          Completed
                        </Badge>
                      )}
                      {rem.status === "dismissed" && (
                        <Badge variant="cancelled" className="text-[10px]">
                          Dismissed
                        </Badge>
                      )}
                      <span className="text-[11px] font-medium text-[var(--muted-foreground)]">
                        {rem.workspaceName}
                      </span>
                    </div>

                    <div
                      className={cn(
                        "text-sm font-semibold text-[var(--foreground)]",
                        rem.status !== "pending" && "line-through opacity-75",
                      )}
                    >
                      {rem.title}
                    </div>

                    {rem.description && (
                      <p className="text-xs text-[var(--muted-foreground)]">
                        {rem.description}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--muted-foreground)]">
                      <span className="inline-flex items-center gap-1 font-medium text-[var(--foreground)]">
                        <CalendarClock className="h-3 w-3 text-[var(--muted-foreground)]" />
                        {formatReminderIstSchedule(rem.dueDate, rem.dueTime)}
                      </span>
                      {rem.entityType && rem.entityId && (
                        <Link
                          href={linkedHref}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--foreground)] hover:bg-[var(--surface-hover)]"
                        >
                          {REMINDER_ENTITY_TYPE_LABELS[rem.entityType]}
                          {rem.entityLabel ? `: ${rem.entityLabel}` : ""}
                          <ExternalLink className="h-2.5 w-2.5" />
                        </Link>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {rem.status === "pending" ? (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busyActionId === rem.id}
                          onClick={() =>
                            void handleReminderStatus(rem, "completed")
                          }
                          className="h-8 text-xs text-[var(--money-in-text)]"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Complete
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={busyActionId === rem.id}
                          onClick={() => openEditReminderModal(rem)}
                          className="h-8 text-xs"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          Edit
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={busyActionId === rem.id}
                          onClick={() =>
                            void handleReminderStatus(rem, "dismissed")
                          }
                          className="h-8 text-xs text-[var(--muted-foreground)]"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Dismiss
                        </Button>
                      </>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busyActionId === rem.id}
                        onClick={() =>
                          void handleReminderStatus(rem, "pending")
                        }
                        className="h-8 text-xs"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Reopen
                      </Button>
                    )}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Create / Edit Reminder Dialog */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {editingReminder ? "Edit Reminder" : "New Reminder"}
            </DialogTitle>
            <DialogDescription>
              Schedule a workspace-scoped reminder with optional IST time and linked ERP record.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveReminder} className="space-y-3.5">
            {formError && (
              <div className="rounded-lg border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                {formError}
              </div>
            )}

            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--foreground)]">
                Workspace Scope
              </label>
              <select
                value={formWorkspaceId}
                disabled={Boolean(editingReminder)}
                onChange={(e) => {
                  setFormWorkspaceId(e.target.value);
                  setFormEntityId("");
                }}
                className={SELECT_CONTROL_CLASS}
                required
              >
                {writableWorkspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.kind === "personal" ? "Personal" : "Company"})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--foreground)]">
                Reminder Title
              </label>
              <Input
                value={formTitle}
                onChange={(e) => setFormTitle(e.target.value)}
                placeholder="e.g. Follow up for GST invoice payment"
                maxLength={200}
                required
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  Due Date
                </label>
                <Input
                  type="date"
                  value={formDueDate}
                  onChange={(e) => setFormDueDate(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  Time (IST, optional)
                </label>
                <Input
                  type="time"
                  value={formDueTime}
                  onChange={(e) => setFormDueTime(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  Priority
                </label>
                <select
                  value={formPriority}
                  onChange={(e) =>
                    setFormPriority(e.target.value as ReminderPriority)
                  }
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  Link Entity Type (optional)
                </label>
                <select
                  value={formEntityType}
                  onChange={(e) => {
                    setFormEntityType(
                      e.target.value as ReminderLinkableEntityType | "",
                    );
                    setFormEntityId("");
                  }}
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="">None</option>
                  {(
                    Object.keys(
                      REMINDER_ENTITY_TYPE_LABELS,
                    ) as ReminderLinkableEntityType[]
                  ).map((k) => (
                    <option key={k} value={k}>
                      {REMINDER_ENTITY_TYPE_LABELS[k]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  Linked Record
                </label>
                <select
                  value={formEntityId}
                  disabled={!formEntityType}
                  onChange={(e) => setFormEntityId(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                  required={Boolean(formEntityType)}
                >
                  <option value="">
                    {formEntityType
                      ? scopedEntityOptions.length === 0
                        ? "No records in this workspace"
                        : "Select record..."
                      : "Choose type first"}
                  </option>
                  {scopedEntityOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--foreground)]">
                Notes / Description (optional)
              </label>
              <textarea
                value={formDescription}
                onChange={(e) => setFormDescription(e.target.value)}
                rows={3}
                maxLength={2000}
                placeholder="Additional context or action checklist..."
                className="w-full rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--foreground)] focus-visible:border-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25231F]/15"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setModalOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={savingForm}>
                {savingForm
                  ? "Saving..."
                  : editingReminder
                    ? "Save Changes"
                    : "Create Reminder"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function NotificationsCacheSync({
  data,
  schemaPending,
  errorMessage,
}: {
  data: NotificationsCenterPageData;
  schemaPending: boolean;
  errorMessage?: string;
}) {
  return (
    <ModuleCacheSync
      moduleKey="notifications"
      data={data}
      schemaPending={schemaPending}
      errorMessage={errorMessage}
    />
  );
}

export function NotificationsCachedFallback() {
  const cached =
    useCachedModuleSnapshot<NotificationsCenterPageData>("notifications");
  if (!cached) {
    return (
      <InlineRoutePendingState
        title="Notifications & Reminders"
        description="Loading your alerts, upcoming dues, and reminders..."
      />
    );
  }
  return (
    <>
      <BackgroundSyncBanner />
      <NotificationsManager
        initialData={cached.data}
        schemaPending={cached.schemaPending}
      />
    </>
  );
}
