"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDownLeft,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  Edit3,
  ExternalLink,
  History,
  Loader2,
  Pause,
  Play,
  Plus,
  Repeat,
  Search,
  SkipForward,
  Sparkles,
  Trash2,
  X,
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
import { Textarea } from "@/components/ui/textarea";
import {
  resolveDefaultDestinationWorkspaceId,
  WorkspaceDestinationField,
} from "@/components/workspace/workspace-destination-field";
import { useWorkspace } from "@/context/workspace-context";
import {
  createRecurringScheduleAction,
  processDueAutoRecurringAction,
  setRecurringScheduleStatusAction,
  triggerRecurringOccurrenceAction,
  updateRecurringScheduleAction,
} from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import type {
  RecurringOccurrenceWithTransaction,
  RecurringSchedulesPageData,
} from "@/lib/data/business-queries";
import {
  computeNextOccurrenceYmd,
  formatRecurringFrequencyLabel,
  getTodayIstYmd,
  parseStrictCalendarYmd,
  RECURRING_CUSTOM_UNITS,
  RECURRING_FREQUENCIES,
  RECURRING_FREQUENCY_LABELS,
  type RecurringCustomUnit,
  type RecurringExecutionMode,
  type RecurringFrequency,
  type RecurringScheduleStatus,
} from "@/lib/finance/recurring";
import { formatCurrency } from "@/lib/format";
import {
  MODULE_ICON_TONES,
  SELECT_CONTROL_CLASS,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import {
  MONEY_IN_CATEGORY_GROUPS,
  MONEY_OUT_CATEGORY_GROUPS,
  PAYMENT_METHODS,
} from "@/lib/validation/business-constants";
import type {
  PaymentMethod,
  RecurringScheduleRecord,
} from "@/types/workspace";

function getStatusBadgeVariant(
  status: RecurringScheduleStatus,
): NonNullable<BadgeProps["variant"]> {
  if (status === "active") return "positive";
  if (status === "paused") return "warning";
  if (status === "cancelled") return "negative";
  return "neutral";
}

function formatShortDate(ymd: string | null): string {
  if (!ymd) return "—";
  const parsed = parseStrictCalendarYmd(ymd);
  if (!parsed) return ymd;
  const d = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day));
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "UTC",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(d);
}

export function RecurringManager({
  initialData,
  schemaPending,
  errorMessage,
}: {
  initialData: RecurringSchedulesPageData;
  schemaPending: boolean;
  errorMessage?: string;
}) {
  const router = useRouter();
  const { workspaces, activeWorkspace, scopedWorkspaceIds } = useWorkspace();

  const todayYmd = React.useMemo(() => getTodayIstYmd(), []);
  const companyWorkspaces = React.useMemo(
    () => workspaces.filter((w) => w.kind === "company"),
    [workspaces],
  );

  // Filters
  const [search, setSearch] = React.useState("");
  const [directionFilter, setDirectionFilter] = React.useState<"all" | "in" | "out">("all");
  const [statusFilter, setStatusFilter] = React.useState<"all" | RecurringScheduleStatus>("all");
  const [workspaceFilter, setWorkspaceFilter] = React.useState("all");

  // Feedback & busy tracking
  const [busyKey, setBusyKey] = React.useState<string | null>(null);
  const [banner, setBanner] = React.useState<{
    type: "success" | "error";
    text: string;
    txId?: string | null;
  } | null>(null);

  // Create / Edit modal state
  const [formOpen, setFormOpen] = React.useState(false);
  const [editingSchedule, setEditingSchedule] =
    React.useState<RecurringScheduleRecord | null>(null);
  const [fWorkspaceId, setFWorkspaceId] = React.useState("");
  const [fDirection, setFDirection] = React.useState<"in" | "out">("out");
  const [fTitle, setFTitle] = React.useState("");
  const [fAmount, setFAmount] = React.useState("");
  const [fCategory, setFCategory] = React.useState("Vendor Payment");
  const [fMethod, setFMethod] = React.useState<PaymentMethod>("bank_transfer");
  const [fPersonId, setFPersonId] = React.useState("");
  const [fProjectId, setFProjectId] = React.useState("");
  const [fFrequency, setFFrequency] =
    React.useState<RecurringFrequency>("monthly");
  const [fCustomInterval, setFCustomInterval] = React.useState("1");
  const [fCustomUnit, setFCustomUnit] =
    React.useState<RecurringCustomUnit>("months");
  const [fExecutionMode, setFExecutionMode] =
    React.useState<RecurringExecutionMode>("auto");
  const [fStartDate, setFStartDate] = React.useState(todayYmd);
  const [fEndDate, setFEndDate] = React.useState("");
  const [fNotes, setFNotes] = React.useState("");
  const [formSaving, setFormSaving] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);

  // Occurrences history modal & cancel confirmation
  const [historySchedule, setHistorySchedule] =
    React.useState<RecurringScheduleRecord | null>(null);
  const [confirmCancelSchedule, setConfirmCancelSchedule] =
    React.useState<RecurringScheduleRecord | null>(null);

  function openCreateModal() {
    setEditingSchedule(null);
    setFWorkspaceId(
      resolveDefaultDestinationWorkspaceId(workspaces, activeWorkspace),
    );
    setFDirection("out");
    setFTitle("");
    setFAmount("");
    setFCategory("Rent & Utilities");
    setFMethod("bank_transfer");
    setFPersonId("");
    setFProjectId("");
    setFFrequency("monthly");
    setFCustomInterval("1");
    setFCustomUnit("months");
    setFExecutionMode("auto");
    setFStartDate(todayYmd);
    setFEndDate("");
    setFNotes("");
    setFormError(null);
    setFormOpen(true);
  }

  function openEditModal(sched: RecurringScheduleRecord) {
    setEditingSchedule(sched);
    setFWorkspaceId(sched.workspaceId);
    setFDirection(sched.direction);
    setFTitle(sched.title);
    setFAmount(String(sched.amount));
    setFCategory(sched.category);
    setFMethod(sched.paymentMethod);
    setFPersonId(sched.personId ?? "");
    setFProjectId(sched.projectId ?? "");
    setFFrequency(sched.frequency);
    setFCustomInterval(String(sched.customInterval));
    setFCustomUnit(sched.customUnit);
    setFExecutionMode(sched.executionMode);
    setFStartDate(sched.startDate);
    setFEndDate(sched.endDate ?? "");
    setFNotes(sched.notes ?? "");
    setFormError(null);
    setFormOpen(true);
  }

  const workspacePeople = React.useMemo(() => {
    if (!fWorkspaceId) return [];
    return initialData.people.filter((p) =>
      p.associatedWorkspaceIds.includes(fWorkspaceId),
    );
  }, [initialData.people, fWorkspaceId]);

  const workspaceProjects = React.useMemo(() => {
    if (!fWorkspaceId) return [];
    return initialData.projects.filter((p) => p.workspaceId === fWorkspaceId);
  }, [initialData.projects, fWorkspaceId]);

  const categoryGroups = React.useMemo(() => {
    const builtIn =
      fDirection === "in"
        ? MONEY_IN_CATEGORY_GROUPS
        : MONEY_OUT_CATEGORY_GROUPS;
    const customList = (
      initialData.customCategoriesByWorkspace[fWorkspaceId] ?? []
    )
      .filter((c) => c.direction === fDirection && !c.archived)
      .map((c) => c.name);
    if (customList.length === 0) return [...builtIn];
    return [
      { group: "Workspace Custom Categories", items: customList },
      ...builtIn,
    ];
  }, [fDirection, fWorkspaceId, initialData.customCategoriesByWorkspace]);

  const previewSecondOccurrence = React.useMemo(() => {
    const parsedStart = parseStrictCalendarYmd(fStartDate);
    if (!parsedStart) return null;
    try {
      return computeNextOccurrenceYmd({
        anchorDay: parsedStart.day,
        currentDateYmd: fStartDate,
        frequency: fFrequency,
        customInterval: Number(fCustomInterval) || 1,
        customUnit: fCustomUnit,
      });
    } catch {
      return null;
    }
  }, [fStartDate, fFrequency, fCustomInterval, fCustomUnit]);

  const dueSchedules = React.useMemo(
    () =>
      initialData.schedules.filter(
        (s) =>
          s.status === "active" &&
          s.nextRunDate !== null &&
          s.nextRunDate <= todayYmd,
      ),
    [initialData.schedules, todayYmd],
  );

  const filteredSchedules = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return initialData.schedules.filter((s) => {
      if (directionFilter !== "all" && s.direction !== directionFilter) {
        return false;
      }
      if (statusFilter !== "all" && s.status !== statusFilter) {
        return false;
      }
      if (
        activeWorkspace.kind === "consolidated" &&
        workspaceFilter !== "all" &&
        s.workspaceId !== workspaceFilter
      ) {
        return false;
      }
      if (!q) return true;
      return [
        s.title,
        s.category,
        s.personName ?? "",
        s.projectName ?? "",
        s.workspaceName,
      ].some((v) => v.toLowerCase().includes(q));
    });
  }, [
    initialData.schedules,
    search,
    directionFilter,
    statusFilter,
    activeWorkspace.kind,
    workspaceFilter,
  ]);

  const activeCount = initialData.schedules.filter(
    (s) => s.status === "active",
  ).length;
  const pausedCount = initialData.schedules.filter(
    (s) => s.status === "paused",
  ).length;

  async function handleSaveForm(e: React.FormEvent) {
    e.preventDefault();
    if (formSaving) return;
    if (!fWorkspaceId) {
      setFormError("Choose a company or Personal workspace.");
      return;
    }

    setFormSaving(true);
    setFormError(null);

    const payload = {
      workspaceId: fWorkspaceId,
      direction: fDirection,
      title: fTitle.trim(),
      amount: Number(fAmount),
      category: fCategory.trim(),
      paymentMethod: fMethod,
      personId: fPersonId || null,
      projectId: fProjectId || null,
      notes: fNotes.trim() || null,
      frequency: fFrequency,
      customInterval: Number(fCustomInterval) || 1,
      customUnit: fCustomUnit,
      executionMode: fExecutionMode,
      startDate: fStartDate,
      endDate: fEndDate.trim() || null,
    };

    const res = editingSchedule
      ? await updateRecurringScheduleAction({
          ...payload,
          scheduleId: editingSchedule.id,
        })
      : await createRecurringScheduleAction(payload);

    setFormSaving(false);
    if (res.status === "error") {
      setFormError(res.message ?? "Unable to save schedule.");
      return;
    }

    setFormOpen(false);
    invalidateModulesForDomain("recurring");
    setBanner({
      type: "success",
      text: res.message ?? "Schedule saved.",
    });
    router.refresh();
  }

  async function handleOccurrenceOperation(
    sched: RecurringScheduleRecord,
    operation: "generate" | "skip",
  ) {
    const key = `${operation}:${sched.id}`;
    if (busyKey) return;
    setBusyKey(key);
    setBanner(null);

    const res = await triggerRecurringOccurrenceAction({
      scheduleId: sched.id,
      workspaceId: sched.workspaceId,
      operation,
    });

    setBusyKey(null);
    if (res.status === "error") {
      setBanner({
        type: "error",
        text: res.message ?? "Operation failed.",
      });
      return;
    }

    invalidateModulesForDomain("recurring");
    invalidateModulesForDomain("transaction");
    window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
    setBanner({
      type: "success",
      text: res.message ?? "Occurrence processed.",
      txId: res.data?.transactionId ?? null,
    });
    router.refresh();
  }

  async function handleRunAllDueAuto() {
    if (busyKey) return;
    setBusyKey("batch");
    setBanner(null);

    const res = await processDueAutoRecurringAction(scopedWorkspaceIds);
    setBusyKey(null);
    if (res.status === "error") {
      setBanner({
        type: "error",
        text: res.message ?? "Unable to run due schedules.",
      });
      return;
    }

    invalidateModulesForDomain("recurring");
    if ((res.data?.generated ?? 0) > 0) {
      invalidateModulesForDomain("transaction");
    }
    window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
    setBanner({
      type: "success",
      text: res.message ?? "Due schedules checked.",
    });
    router.refresh();
  }

  async function handleStatusChange(
    sched: RecurringScheduleRecord,
    nextStatus: "active" | "paused" | "cancelled",
  ) {
    const key = `status:${sched.id}`;
    if (busyKey) return;
    setBusyKey(key);
    setBanner(null);

    const res = await setRecurringScheduleStatusAction({
      scheduleId: sched.id,
      workspaceId: sched.workspaceId,
      nextStatus,
    });

    setBusyKey(null);
    setConfirmCancelSchedule(null);
    if (res.status === "error") {
      setBanner({
        type: "error",
        text: res.message ?? "Unable to update schedule status.",
      });
      return;
    }

    invalidateModulesForDomain("recurring");
    setBanner({
      type: "success",
      text: res.message ?? "Schedule status updated.",
    });
    router.refresh();
  }

  const historyOccurrences: RecurringOccurrenceWithTransaction[] = React.useMemo(
    () =>
      historySchedule
        ? initialData.occurrences.filter(
            (o) => o.scheduleId === historySchedule.id,
          )
        : [],
    [historySchedule, initialData.occurrences],
  );

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div
            className={cn(
              "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border",
              MODULE_ICON_TONES.recurring,
            )}
          >
            <Repeat className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
                Recurring Transactions
              </h1>
              <Badge variant="neutral">{activeWorkspace.name}</Badge>
            </div>
            <p className="mt-1 text-xs sm:text-sm text-[var(--muted-foreground)]">
              Automate or review scheduled Money In & Money Out entries safely with duplicate protection and Recycle Bin compatibility.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={Boolean(busyKey)}
            onClick={handleRunAllDueAuto}
          >
            {busyKey === "batch" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            Run Due Auto
          </Button>
          <Button type="button" size="sm" onClick={openCreateModal}>
            <Plus className="h-4 w-4" />
            New Schedule
          </Button>
        </div>
      </div>

      {(schemaPending || errorMessage) && (
        <SchemaPendingNotice
          moduleName="Recurring Transactions"
          schemaPending={schemaPending}
          errorMessage={errorMessage}
          onRetry={() => router.refresh()}
        />
      )}

      {banner && (
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-4 py-2.5 text-xs",
            banner.type === "error"
              ? "border-[var(--money-out-border)] bg-[var(--money-out-bg)] text-[var(--money-out-text)]"
              : "border-[var(--money-in-border)] bg-[var(--money-in-bg)] text-[var(--money-in-text)]",
          )}
        >
          <span>{banner.text}</span>
          <div className="flex items-center gap-2">
            {banner.txId && (
              <Link
                href={`/money/${banner.txId}`}
                className="font-semibold underline"
              >
                Open Generated Transaction →
              </Link>
            )}
            <button
              type="button"
              aria-label="Dismiss message"
              onClick={() => setBanner(null)}
              className="rounded p-0.5 hover:bg-black/5 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Summary Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Card tone="sage" className="p-4">
          <div className="text-xs font-medium text-[var(--money-in-text)]/80">
            Active Schedules
          </div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--money-in-text)]">
            {activeCount}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--money-in-text)]/75">
            {pausedCount} paused
          </div>
        </Card>
        <Card tone="blue" className="p-4">
          <div className="text-xs font-medium text-[var(--net-text)]/80">
            Due Today or Overdue
          </div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--net-text)]">
            {dueSchedules.length}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--net-text)]/75">
            Ready to generate or review ({todayYmd})
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-xs font-medium text-[var(--muted-foreground)]">
            Recorded Occurrences
          </div>
          <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--foreground)]">
            {initialData.occurrences.filter((o) => o.status === "generated").length}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
            {initialData.occurrences.filter((o) => o.status === "skipped").length} skipped
          </div>
        </Card>
      </div>

      {/* Due for Review / Action Strip */}
      {dueSchedules.length > 0 && (
        <Card className="border-[var(--pending-border)] bg-[var(--pending-bg)]/45 p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--pending-text)]">
              <CalendarClock className="h-4 w-4" />
              Due Occurrences ({dueSchedules.length})
            </div>
            <span className="text-[11px] text-[var(--muted-foreground)]">
              Review-mode schedules await approval; auto-mode due items can run individually or via Run Due Auto.
            </span>
          </div>
          <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3">
            {dueSchedules.slice(0, 6).map((s) => (
              <div
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 font-semibold text-[var(--foreground)]">
                    <span>{s.title}</span>
                    <Badge
                      variant={s.direction === "in" ? "positive" : "negative"}
                      className="text-[10px]"
                    >
                      {s.direction === "in" ? "+" : "-"}
                      {formatCurrency(s.amount)}
                    </Badge>
                    <Badge variant="outline" className="text-[10px]">
                      {s.executionMode === "review" ? "Needs Review" : "Auto Due"}
                    </Badge>
                  </div>
                  <div className="text-[11px] text-[var(--muted-foreground)]">
                    Due {formatShortDate(s.nextRunDate)} · {s.workspaceName}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    disabled={Boolean(busyKey)}
                    onClick={() => handleOccurrenceOperation(s, "generate")}
                    className="h-7 px-2.5 text-[11px]"
                  >
                    <CheckCircle2 className="h-3 w-3" />
                    {s.executionMode === "review" ? "Approve & Post" : "Generate Now"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={Boolean(busyKey)}
                    onClick={() => handleOccurrenceOperation(s, "skip")}
                    className="h-7 px-2.5 text-[11px]"
                  >
                    <SkipForward className="h-3 w-3" />
                    Skip
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Search & Filters */}
      <Card className="p-3.5">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-12">
          <div className="relative lg:col-span-4">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search schedule title, category, person..."
              className="pl-8 text-xs"
            />
          </div>

          <div className="lg:col-span-2">
            <select
              aria-label="Filter by direction"
              value={directionFilter}
              onChange={(e) =>
                setDirectionFilter(e.target.value as "all" | "in" | "out")
              }
              className={SELECT_CONTROL_CLASS}
            >
              <option value="all">In & Out</option>
              <option value="in">Money In Only</option>
              <option value="out">Money Out Only</option>
            </select>
          </div>

          <div className="lg:col-span-2">
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(
                  e.target.value as "all" | RecurringScheduleStatus,
                )
              }
              className={SELECT_CONTROL_CLASS}
            >
              <option value="all">All Statuses</option>
              <option value="active">Active</option>
              <option value="paused">Paused</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>

          {activeWorkspace.kind === "consolidated" &&
            companyWorkspaces.length > 1 && (
              <div className="lg:col-span-2">
                <select
                  aria-label="Filter by workspace"
                  value={workspaceFilter}
                  onChange={(e) => setWorkspaceFilter(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="all">All Companies</option>
                  {companyWorkspaces.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
        </div>
      </Card>

      {/* Schedule List */}
      {!schemaPending &&
      !errorMessage &&
      filteredSchedules.length === 0 ? (
        <EmptyState
          icon={<Repeat className="h-5 w-5" />}
          title={
            initialData.schedules.length === 0
              ? "No recurring schedules yet."
              : "No schedules match your filters."
          }
          description="Set up recurring rent, retainers, subscriptions, EMIs, or customer invoices with automatic or review-first posting."
          actionLabel="New Schedule"
          onAction={openCreateModal}
        />
      ) : (
        <>
          {/* Desktop Table */}
          <Card className="hidden md:block overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)] text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                  <tr>
                    <th className="px-4 py-3">Schedule</th>
                    <th className="px-4 py-3">Workspace</th>
                    <th className="px-4 py-3">Frequency</th>
                    <th className="px-4 py-3">Next Occurrence</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {filteredSchedules.map((s) => {
                    const isDue =
                      s.status === "active" &&
                      s.nextRunDate !== null &&
                      s.nextRunDate <= todayYmd;
                    const mutable =
                      s.status === "active" || s.status === "paused";

                    return (
                      <tr
                        key={s.id}
                        className="transition-colors hover:bg-[var(--surface-subtle)]/65"
                      >
                        <td className="px-4 py-3 min-w-[200px]">
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-[var(--foreground)]">
                              {s.title}
                            </span>
                            <Badge variant="outline" className="text-[10px]">
                              {s.executionMode === "review" ? "Review" : "Auto"}
                            </Badge>
                          </div>
                          <div className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                            {s.category}
                            {s.personName ? ` · ${s.personName}` : ""}
                            {s.projectName ? ` · ${s.projectName}` : ""}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-[var(--muted-foreground)] whitespace-nowrap">
                          {s.workspaceName}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="font-medium text-[var(--foreground)]">
                            {formatRecurringFrequencyLabel(
                              s.frequency,
                              s.customInterval,
                              s.customUnit,
                            )}
                          </div>
                          {s.endDate && (
                            <div className="text-[10px] text-[var(--muted-foreground)]">
                              Until {formatShortDate(s.endDate)}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap tabular-nums">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[var(--foreground)]">
                              {formatShortDate(s.nextRunDate)}
                            </span>
                            {isDue && (
                              <Badge variant="warning" className="text-[10px]">
                                Due
                              </Badge>
                            )}
                          </div>
                          <div className="text-[10px] text-[var(--muted-foreground)]">
                            {s.occurrencesGenerated} generated
                          </div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <Badge variant={getStatusBadgeVariant(s.status)}>
                            {s.status}
                          </Badge>
                        </td>
                        <td
                          className={cn(
                            "px-4 py-3 text-right font-semibold tabular-nums whitespace-nowrap",
                            s.direction === "in"
                              ? "text-[var(--money-in-text)]"
                              : "text-[var(--money-out-text)]",
                          )}
                        >
                          {s.direction === "in" ? "+" : "-"}
                          {formatCurrency(s.amount)}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1">
                            {isDue && (
                              <button
                                type="button"
                                title="Generate due transaction"
                                disabled={Boolean(busyKey)}
                                onClick={() =>
                                  handleOccurrenceOperation(s, "generate")
                                }
                                className="rounded-[8px] border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[10px] font-medium text-[var(--foreground)] hover:bg-[var(--surface-subtle)] cursor-pointer"
                              >
                                Generate
                              </button>
                            )}
                            {s.status === "active" && s.nextRunDate && (
                              <button
                                type="button"
                                title="Skip next occurrence"
                                disabled={Boolean(busyKey)}
                                onClick={() =>
                                  handleOccurrenceOperation(s, "skip")
                                }
                                className="rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--surface-subtle)] cursor-pointer"
                              >
                                <SkipForward className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              title="View generated transactions & occurrences"
                              onClick={() => setHistorySchedule(s)}
                              className="rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--surface-subtle)] cursor-pointer"
                            >
                              <History className="h-3.5 w-3.5" />
                            </button>
                            {mutable && (
                              <>
                                <button
                                  type="button"
                                  title="Edit schedule"
                                  onClick={() => openEditModal(s)}
                                  className="rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--surface-subtle)] cursor-pointer"
                                >
                                  <Edit3 className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  title={
                                    s.status === "paused"
                                      ? "Resume schedule"
                                      : "Pause schedule"
                                  }
                                  disabled={Boolean(busyKey)}
                                  onClick={() =>
                                    handleStatusChange(
                                      s,
                                      s.status === "paused"
                                        ? "active"
                                        : "paused",
                                    )
                                  }
                                  className="rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--surface-subtle)] cursor-pointer"
                                >
                                  {s.status === "paused" ? (
                                    <Play className="h-3.5 w-3.5" />
                                  ) : (
                                    <Pause className="h-3.5 w-3.5" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  title="Cancel schedule"
                                  disabled={Boolean(busyKey)}
                                  onClick={() => setConfirmCancelSchedule(s)}
                                  className="rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-1 text-[var(--money-out-text)] hover:bg-[var(--money-out-bg)] cursor-pointer"
                                >
                                  <XCircle className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>

          {/* Mobile Cards */}
          <div className="space-y-2.5 md:hidden">
            {filteredSchedules.map((s) => {
              const isDue =
                s.status === "active" &&
                s.nextRunDate !== null &&
                s.nextRunDate <= todayYmd;
              const mutable = s.status === "active" || s.status === "paused";

              return (
                <Card key={s.id} className="p-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-semibold text-[var(--foreground)]">
                          {s.title}
                        </span>
                        <Badge variant={getStatusBadgeVariant(s.status)}>
                          {s.status}
                        </Badge>
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                        {formatRecurringFrequencyLabel(
                          s.frequency,
                          s.customInterval,
                          s.customUnit,
                        )}{" "}
                        · {s.workspaceName}
                      </div>
                    </div>
                    <span
                      className={cn(
                        "shrink-0 text-sm font-semibold tabular-nums",
                        s.direction === "in"
                          ? "text-[var(--money-in-text)]"
                          : "text-[var(--money-out-text)]",
                      )}
                    >
                      {s.direction === "in" ? "+" : "-"}
                      {formatCurrency(s.amount)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-2 text-[11px] text-[var(--muted-foreground)]">
                    <span>
                      Next: {formatShortDate(s.nextRunDate)}
                      {isDue ? " (Due)" : ""}
                    </span>
                    <span>
                      {s.occurrencesGenerated} generated ·{" "}
                      {s.executionMode === "review" ? "Review" : "Auto"}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {isDue && (
                      <Button
                        type="button"
                        size="sm"
                        disabled={Boolean(busyKey)}
                        onClick={() => handleOccurrenceOperation(s, "generate")}
                      >
                        Generate
                      </Button>
                    )}
                    {s.status === "active" && s.nextRunDate && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={Boolean(busyKey)}
                        onClick={() => handleOccurrenceOperation(s, "skip")}
                      >
                        Skip
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setHistorySchedule(s)}
                    >
                      History
                    </Button>
                    {mutable && (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => openEditModal(s)}
                        >
                          Edit
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={Boolean(busyKey)}
                          onClick={() =>
                            handleStatusChange(
                              s,
                              s.status === "paused" ? "active" : "paused",
                            )
                          }
                        >
                          {s.status === "paused" ? "Resume" : "Pause"}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="danger"
                          disabled={Boolean(busyKey)}
                          onClick={() => setConfirmCancelSchedule(s)}
                        >
                          Cancel
                        </Button>
                      </>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        </>
      )}

      {/* Create / Edit Modal */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="max-w-xl max-h-[90dvh] overflow-y-auto">
          <DialogHeader className="border-b border-[var(--border)] pb-3">
            <DialogTitle>
              {editingSchedule
                ? "Edit Recurring Schedule"
                : "New Recurring Transaction"}
            </DialogTitle>
            <DialogDescription>
              Schedule automatic or review-first Money In / Money Out transactions.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveForm} className="space-y-4 p-5 pt-4 text-xs">
            {/* Direction Toggle */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setFDirection("out");
                  setFCategory("Rent & Utilities");
                }}
                className={cn(
                  "flex items-center justify-center gap-1.5 rounded-[12px] border px-3 py-2 font-semibold cursor-pointer",
                  fDirection === "out"
                    ? "border-[var(--money-out-border)] bg-[var(--money-out-bg)] text-[var(--money-out-text)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)]",
                )}
              >
                <ArrowUpRight className="h-3.5 w-3.5" />
                Recurring Money Out
              </button>
              <button
                type="button"
                onClick={() => {
                  setFDirection("in");
                  setFCategory("Customer Payment");
                }}
                className={cn(
                  "flex items-center justify-center gap-1.5 rounded-[12px] border px-3 py-2 font-semibold cursor-pointer",
                  fDirection === "in"
                    ? "border-[var(--money-in-border)] bg-[var(--money-in-bg)] text-[var(--money-in-text)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)]",
                )}
              >
                <ArrowDownLeft className="h-3.5 w-3.5" />
                Recurring Money In
              </button>
            </div>

            {!editingSchedule && (
              <WorkspaceDestinationField
                id="recurring-workspace"
                label="Workspace *"
                value={fWorkspaceId}
                onChange={(wsId) => {
                  setFWorkspaceId(wsId);
                  setFPersonId("");
                  setFProjectId("");
                }}
              />
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-medium text-[var(--foreground)]">
                  Description / Title *
                </label>
                <Input
                  required
                  value={fTitle}
                  onChange={(e) => setFTitle(e.target.value)}
                  placeholder="e.g., Office Rent, Retainer Fee"
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[var(--foreground)]">
                  Amount (INR) *
                </label>
                <Input
                  required
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={fAmount}
                  onChange={(e) => setFAmount(e.target.value)}
                  placeholder="0.00"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-medium text-[var(--foreground)]">
                  Category *
                </label>
                <select
                  value={fCategory}
                  onChange={(e) => setFCategory(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                >
                  {categoryGroups.map((grp) => (
                    <optgroup key={grp.group} label={grp.group}>
                      {grp.items.map((item) => (
                        <option key={item} value={item}>
                          {item}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                  <option value="General">General</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium text-[var(--foreground)]">
                  Payment Method
                </label>
                <select
                  value={fMethod}
                  onChange={(e) =>
                    setFMethod(e.target.value as PaymentMethod)
                  }
                  className={SELECT_CONTROL_CLASS}
                >
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {m.replace("_", " ").toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-medium text-[var(--foreground)]">
                  Person (optional)
                </label>
                <select
                  value={fPersonId}
                  onChange={(e) => setFPersonId(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                  disabled={!fWorkspaceId}
                >
                  <option value="">None</option>
                  {workspacePeople.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.fullName}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium text-[var(--foreground)]">
                  Project (optional)
                </label>
                <select
                  value={fProjectId}
                  onChange={(e) => setFProjectId(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                  disabled={!fWorkspaceId}
                >
                  <option value="">None</option>
                  {workspaceProjects.map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {pr.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-medium text-[var(--foreground)]">
                  Frequency *
                </label>
                <select
                  value={fFrequency}
                  onChange={(e) =>
                    setFFrequency(e.target.value as RecurringFrequency)
                  }
                  className={SELECT_CONTROL_CLASS}
                >
                  {RECURRING_FREQUENCIES.map((freq) => (
                    <option key={freq} value={freq}>
                      {RECURRING_FREQUENCY_LABELS[freq]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block font-medium text-[var(--foreground)]">
                  Generation Mode
                </label>
                <select
                  value={fExecutionMode}
                  onChange={(e) =>
                    setFExecutionMode(e.target.value as RecurringExecutionMode)
                  }
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="auto">Auto-generate when due</option>
                  <option value="review">Review & approve before generating</option>
                </select>
              </div>
            </div>

            {fFrequency === "custom" && (
              <div className="grid grid-cols-2 gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3">
                <div>
                  <label className="mb-1 block font-medium text-[var(--foreground)]">
                    Repeat Every
                  </label>
                  <Input
                    type="number"
                    min="1"
                    max="365"
                    value={fCustomInterval}
                    onChange={(e) => setFCustomInterval(e.target.value)}
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-[var(--foreground)]">
                    Interval Unit
                  </label>
                  <select
                    value={fCustomUnit}
                    onChange={(e) =>
                      setFCustomUnit(e.target.value as RecurringCustomUnit)
                    }
                    className={SELECT_CONTROL_CLASS}
                  >
                    {RECURRING_CUSTOM_UNITS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-medium text-[var(--foreground)]">
                  Start Date *
                </label>
                <Input
                  required
                  type="date"
                  value={fStartDate}
                  onChange={(e) => setFStartDate(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block font-medium text-[var(--foreground)]">
                  End Date (optional)
                </label>
                <Input
                  type="date"
                  value={fEndDate}
                  onChange={(e) => setFEndDate(e.target.value)}
                />
              </div>
            </div>

            {previewSecondOccurrence && (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 text-[11px] text-[var(--muted-foreground)]">
                Schedule preview: First due{" "}
                <strong className="text-[var(--foreground)]">
                  {formatShortDate(fStartDate)}
                </strong>{" "}
                → Next{" "}
                <strong className="text-[var(--foreground)]">
                  {formatShortDate(previewSecondOccurrence)}
                </strong>
                . Month-end dates (e.g. 31st) clamp cleanly on shorter months.
              </div>
            )}

            <div>
              <label className="mb-1 block font-medium text-[var(--foreground)]">
                Notes (optional)
              </label>
              <Textarea
                rows={2}
                value={fNotes}
                onChange={(e) => setFNotes(e.target.value)}
                placeholder="Optional memo copied onto generated transactions..."
              />
            </div>

            {formError && (
              <p className="rounded-[12px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                {formError}
              </p>
            )}

            <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setFormOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={formSaving}>
                {formSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {editingSchedule ? "Save Schedule" : "Create Schedule"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Generated Occurrences & Transactions History Dialog */}
      <Dialog
        open={Boolean(historySchedule)}
        onOpenChange={(open) => {
          if (!open) setHistorySchedule(null);
        }}
      >
        <DialogContent className="max-w-lg max-h-[85dvh] overflow-y-auto">
          <DialogHeader className="border-b border-[var(--border)] pb-3">
            <DialogTitle>{historySchedule?.title} — Occurrences</DialogTitle>
            <DialogDescription>
              Every generated transaction and skipped occurrence recorded against this schedule.
            </DialogDescription>
          </DialogHeader>
          <div className="p-5 pt-4 space-y-2.5 text-xs">
            {historyOccurrences.length === 0 ? (
              <p className="py-6 text-center text-[var(--muted-foreground)]">
                No occurrences generated or skipped yet.
              </p>
            ) : (
              historyOccurrences.map((occ) => (
                <div
                  key={occ.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3"
                >
                  <div>
                    <div className="flex items-center gap-1.5 font-semibold text-[var(--foreground)]">
                      <span>{formatShortDate(occ.occurrenceDate)}</span>
                      <Badge
                        variant={
                          occ.status === "generated" ? "positive" : "warning"
                        }
                        className="text-[10px]"
                      >
                        {occ.status}
                      </Badge>
                      {occ.transactionRecycled && (
                        <Badge variant="outline" className="text-[10px] gap-1">
                          <Trash2 className="h-2.5 w-2.5" />
                          In Recycle Bin
                        </Badge>
                      )}
                    </div>
                    {occ.transactionPurpose && (
                      <div className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                        {occ.transactionPurpose} ·{" "}
                        {occ.transactionAmount !== null
                          ? formatCurrency(occ.transactionAmount)
                          : ""}
                      </div>
                    )}
                  </div>

                  {occ.transactionId && !occ.transactionRecycled && (
                    <Link
                      href={`/money/${occ.transactionId}`}
                      className="inline-flex items-center gap-1 font-medium text-[var(--net-text)] hover:underline"
                    >
                      Open Tx
                      <ExternalLink className="h-3 w-3" />
                    </Link>
                  )}
                  {occ.transactionId && occ.transactionRecycled && (
                    <Link
                      href="/recycle-bin"
                      className="inline-flex items-center gap-1 font-medium text-[var(--muted-foreground)] hover:underline"
                    >
                      Restore in Recycle Bin
                    </Link>
                  )}
                </div>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Cancel Schedule Confirmation Dialog */}
      <Dialog
        open={Boolean(confirmCancelSchedule)}
        onOpenChange={(open) => {
          if (!open && !busyKey) setConfirmCancelSchedule(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader className="border-b border-[var(--border)] pb-3">
            <DialogTitle>Cancel Recurring Schedule?</DialogTitle>
            <DialogDescription>
              No future transactions will be generated from{" "}
              <strong className="text-[var(--foreground)]">
                {confirmCancelSchedule?.title}
              </strong>
              . Existing generated transactions remain safely untouched.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 p-5 pt-4">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={Boolean(busyKey)}
              onClick={() => setConfirmCancelSchedule(null)}
            >
              Keep Schedule
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              disabled={Boolean(busyKey)}
              onClick={() =>
                confirmCancelSchedule &&
                handleStatusChange(confirmCancelSchedule, "cancelled")
              }
            >
              {busyKey && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Cancel Schedule
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function RecurringCacheSync({
  data,
  schemaPending,
  errorMessage,
}: {
  data: RecurringSchedulesPageData;
  schemaPending: boolean;
  errorMessage?: string;
}) {
  return (
    <ModuleCacheSync
      moduleKey="recurring"
      data={data}
      schemaPending={schemaPending}
      errorMessage={errorMessage}
    />
  );
}

export function RecurringCachedFallback() {
  const cached = useCachedModuleSnapshot<RecurringSchedulesPageData>("recurring");
  if (!cached) {
    return (
      <InlineRoutePendingState
        title="Recurring Transactions"
        description="Loading scheduled Money In & Money Out entries..."
      />
    );
  }
  return (
    <>
      <BackgroundSyncBanner />
      <RecurringManager
        initialData={cached.data}
        schemaPending={cached.schemaPending}
      />
    </>
  );
}

