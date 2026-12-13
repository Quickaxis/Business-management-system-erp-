"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  CheckCircle2,
  CheckSquare,
  Circle,
  Clock,
  FolderKanban,
  Layers,
  Loader2,
  Plus,
  Target,
  User,
} from "lucide-react";
import {
  BackgroundSyncBanner,
  ModuleCacheSync,
  useCachedModuleSnapshot,
} from "@/components/cache/module-cache-bridge";
import { SchemaPendingNotice } from "@/components/feedback/schema-pending-notice";
import {
  EmptyState,
  ErrorState,
  InlineRoutePendingState,
} from "@/components/feedback/status-states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { SpeakToFillButton } from "@/components/ui/speak-to-fill-button";
import { mergeSpokenText } from "@/lib/mobile/voice-input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { TablePagination } from "@/components/ui/table-pagination";
import { Textarea } from "@/components/ui/textarea";
import {
  resolveDefaultDestinationWorkspaceId,
  WorkspaceDestinationField,
} from "@/components/workspace/workspace-destination-field";
import { useWorkspace } from "@/context/workspace-context";
import {
  createTaskAction,
  updateTaskStatusAction,
} from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import {
  COMPACT_SELECT_CLASS,
  MODULE_ICON_TONES,
  SELECT_CONTROL_CLASS,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import {
  TASK_PRIORITIES,
  TASK_STATUSES,
} from "@/lib/validation/business-constants";

const TASKS_PAGE_SIZE = 25;
import type { TaskPriority, TaskRecord, TaskStatus } from "@/types/workspace";

type TaskFilter = "all" | "today" | "overdue" | "upcoming" | "completed";

export function TasksManager({
  initialTasks,
  people: initialPeople = [],
  leads: initialLeads = [],
  projects: initialProjects = [],
  schemaPending,
  errorMessage,
}: {
  initialTasks: TaskRecord[];
  people?: { id: string; workspaceId: string; fullName: string }[];
  leads?: { id: string; workspaceId: string; leadName: string }[];
  projects?: { id: string; workspaceId: string; name: string }[];
  schemaPending: boolean;
  errorMessage?: string;
}) {
  const router = useRouter();
  const { workspaces, activeWorkspace, scopedWorkspaceIds } = useWorkspace();
  const isConsolidated = activeWorkspace.kind === "consolidated";
  const hasLoadError = schemaPending || Boolean(errorMessage);

  const [lazyOptions, setLazyOptions] = React.useState<{
    scopeKey: string;
    people: { id: string; workspaceId: string; fullName: string }[];
    leads: { id: string; workspaceId: string; leadName: string }[];
    projects: { id: string; workspaceId: string; name: string }[];
  } | null>(null);
  const scopeKey = React.useMemo(
    () => scopedWorkspaceIds.join(","),
    [scopedWorkspaceIds],
  );
  const ensureEntityOptionsLoaded = React.useCallback(async () => {
    if (
      initialPeople.length > 0 ||
      initialLeads.length > 0 ||
      initialProjects.length > 0 ||
      !scopeKey ||
      lazyOptions?.scopeKey === scopeKey
    ) {
      return;
    }
    try {
      const res = await fetch(
        `/api/workspace/entity-options?workspaceIds=${encodeURIComponent(scopeKey)}&includeTransactions=0`,
      );
      if (res.ok) {
        const json = (await res.json()) as {
          people?: { id: string; workspaceId: string; fullName: string }[];
          leads?: { id: string; workspaceId: string; leadName: string }[];
          projects?: { id: string; workspaceId: string; name: string }[];
        };
        setLazyOptions({
          scopeKey,
          people: json.people ?? [],
          leads: json.leads ?? [],
          projects: json.projects ?? [],
        });
      }
    } catch {
      // Non-critical dropdown enrichment
    }
  }, [
    initialPeople.length,
    initialLeads.length,
    initialProjects.length,
    scopeKey,
    lazyOptions?.scopeKey,
  ]);

  const people = lazyOptions?.scopeKey === scopeKey ? lazyOptions.people : initialPeople;
  const leads = lazyOptions?.scopeKey === scopeKey ? lazyOptions.leads : initialLeads;
  const projects = lazyOptions?.scopeKey === scopeKey ? lazyOptions.projects : initialProjects;

  const [optimisticTasks, setOptimisticTasks] = React.useState<TaskRecord[]>(
    [],
  );
  const [statusOverrides, setStatusOverrides] = React.useState<
    Record<string, { fromStatus: TaskStatus; nextStatus: TaskStatus }>
  >({});

  const localTasks = React.useMemo(() => {
    const scopeSet = new Set(scopedWorkspaceIds);
    const existingIds = new Set(initialTasks.map((t) => t.id));
    return [
      ...optimisticTasks.filter(
        (t) => !existingIds.has(t.id) && scopeSet.has(t.workspaceId),
      ),
      ...initialTasks,
    ].map((t) => {
      const ov = statusOverrides[t.id];
      if (ov && t.status === ov.fromStatus) {
        return {
          ...t,
          status: ov.nextStatus,
          completedAt:
            ov.nextStatus === "completed" ? new Date().toISOString() : null,
        };
      }
      return t;
    });
  }, [initialTasks, optimisticTasks, statusOverrides, scopedWorkspaceIds]);

  React.useEffect(() => {
    function handleMutated(event: Event) {
      event.preventDefault();
      router.refresh();
    }
    window.addEventListener("business-os:record-mutated", handleMutated);
    return () => {
      window.removeEventListener("business-os:record-mutated", handleMutated);
    };
  }, [router]);

  const [filter, setFilter] = React.useState<TaskFilter>("all");
  const [pageState, setPageState] = React.useState({ key: "", page: 1 });
  const [addOpen, setAddOpen] = React.useState(false);

  const [targetWorkspaceId, setTargetWorkspaceId] = React.useState("");
  const [title, setTitle] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [dueAt, setDueAt] = React.useState("");
  const [priority, setPriority] = React.useState<TaskPriority>("medium");
  const [status, setStatus] = React.useState<TaskStatus>("pending");
  const [personId, setPersonId] = React.useState("");
  const [leadId, setLeadId] = React.useState("");
  const [projectId, setProjectId] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);

  function openAdd() {
    void ensureEntityOptionsLoaded();
    setTargetWorkspaceId(
      resolveDefaultDestinationWorkspaceId(workspaces, activeWorkspace),
    );
    setPersonId("");
    setLeadId("");
    setProjectId("");
    setStatus("pending");
    setPriority("medium");
    setErr(null);
    setAddOpen(true);
  }

  function handleWorkspaceChange(nextWorkspaceId: string) {
    setTargetWorkspaceId(nextWorkspaceId);
    setPersonId("");
    setLeadId("");
    setProjectId("");
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (!targetWorkspaceId) {
      setErr("Choose a destination company or Personal workspace before saving.");
      return;
    }

    setSaving(true);
    setErr(null);

    const res = await createTaskAction({
      workspaceId: targetWorkspaceId,
      title,
      description,
      dueAt,
      priority,
      status,
      personId,
      leadId,
      projectId,
    });

    setSaving(false);
    if (res.status === "error") {
      setErr(res.message ?? "Unable to save task.");
      return;
    }

    const targetWs = workspaces.find((w) => w.id === targetWorkspaceId);
    const optimisticId =
      (res.data as { id?: string } | undefined)?.id ?? `temp-${Date.now()}`;
    setOptimisticTasks((prev) => [
      {
        id: optimisticId,
        workspaceId: targetWorkspaceId,
        workspaceName: targetWs?.name ?? "Workspace",
        title: title.trim(),
        description: description.trim() || null,
        dueAt: dueAt || null,
        priority,
        status,
        completedAt: status === "completed" ? new Date().toISOString() : null,
        personId: personId || null,
        personName:
          people.find((p) => p.id === personId)?.fullName ?? null,
        leadId: leadId || null,
        leadName:
          leads.find((l) => l.id === leadId)?.leadName ?? null,
        projectId: projectId || null,
        projectName:
          projects.find((p) => p.id === projectId)?.name ?? null,
        createdAt: new Date().toISOString(),
      },
      ...prev,
    ]);

    setTitle("");
    setDescription("");
    setDueAt("");
    setPriority("medium");
    setStatus("pending");
    setPersonId("");
    setLeadId("");
    setProjectId("");
    setAddOpen(false);
    invalidateModulesForDomain("task");
  }

  async function handleStatusChange(t: TaskRecord, nextStatus: TaskStatus) {
    setStatusOverrides((prev) => ({
      ...prev,
      [t.id]: { fromStatus: t.status, nextStatus },
    }));
    const res = await updateTaskStatusAction(t.id, t.workspaceId, nextStatus);
    if (res.status !== "error") {
      invalidateModulesForDomain("task");
    }
  }

  const scopedPeople = React.useMemo(
    () =>
      targetWorkspaceId
        ? people.filter((p) => p.workspaceId === targetWorkspaceId)
        : [],
    [people, targetWorkspaceId],
  );
  const scopedLeads = React.useMemo(
    () =>
      targetWorkspaceId
        ? leads.filter((l) => l.workspaceId === targetWorkspaceId)
        : [],
    [leads, targetWorkspaceId],
  );
  const scopedProjects = React.useMemo(
    () =>
      targetWorkspaceId
        ? projects.filter((p) => p.workspaceId === targetWorkspaceId)
        : [],
    [projects, targetWorkspaceId],
  );

  const counts = React.useMemo(() => {
    const now = new Date();
    const todayStart = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
    );
    const todayEnd = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      23,
      59,
      59,
      999,
    );

    const c: Record<TaskFilter, number> = {
      all: localTasks.length,
      today: 0,
      overdue: 0,
      upcoming: 0,
      completed: 0,
    };

    for (const t of localTasks) {
      if (t.status === "completed") {
        c.completed += 1;
        continue;
      }
      if (!t.dueAt) {
        c.upcoming += 1;
        continue;
      }
      const due = new Date(t.dueAt);
      if (due < todayStart) c.overdue += 1;
      else if (due <= todayEnd) c.today += 1;
      else c.upcoming += 1;
    }
    return c;
  }, [localTasks]);

  const filtered = React.useMemo(() => {
    const now = new Date();
    const todayStart = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
    );
    const todayEnd = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      23,
      59,
      59,
      999,
    );

    return localTasks.filter((t) => {
      if (filter === "completed") return t.status === "completed";
      if (filter === "all") return true;
      if (t.status === "completed") return false;
      if (!t.dueAt) return filter === "upcoming";
      const due = new Date(t.dueAt);
      if (filter === "overdue") return due < todayStart;
      if (filter === "today") return due >= todayStart && due <= todayEnd;
      if (filter === "upcoming") return due > todayEnd;
      return true;
    });
  }, [localTasks, filter]);

  const taskFilterKey = `${filter}|${activeWorkspace.id}`;
  const page = pageState.key === taskFilterKey ? pageState.page : 1;
  const setPage = (nextPage: number) =>
    setPageState({ key: taskFilterKey, page: nextPage });

  const totalTaskPages = Math.max(1, Math.ceil(filtered.length / TASKS_PAGE_SIZE));
  const safeTaskPage = Math.min(page, totalTaskPages);
  const paginatedTasks = React.useMemo(
    () =>
      filtered.slice(
        (safeTaskPage - 1) * TASKS_PAGE_SIZE,
        safeTaskPage * TASKS_PAGE_SIZE,
      ),
    [filtered, safeTaskPage],
  );

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div
            className={cn(
              "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border",
              MODULE_ICON_TONES.tasks,
            )}
          >
            <CheckSquare className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
                Tasks
              </h1>
              <Badge variant="positive">{localTasks.length}</Badge>
              {isConsolidated && (
                <Badge variant="yellow">
                  <Layers className="h-3 w-3" />
                  Read-Only Consolidated
                </Badge>
              )}
            </div>
            <p className="mt-1 text-xs sm:text-sm text-[var(--muted-foreground)]">
              {isConsolidated
                ? "Tasks aggregated across your company workspaces (additions prompt for a target company or Personal)."
                : `Action items and deadlines in ${activeWorkspace.name}.`}
            </p>
          </div>
        </div>

        <Button size="sm" onClick={openAdd} className="self-start">
          <Plus className="h-4 w-4" />
          Add Task
        </Button>
      </div>

      {hasLoadError && (
        <SchemaPendingNotice
          moduleName="Tasks"
          schemaPending={schemaPending}
          errorMessage={errorMessage}
          onRetry={() => router.refresh()}
        />
      )}

      {/* Filter Tabs */}
      <div className="flex flex-wrap gap-1.5">
        {(
          [
            ["all", "All Tasks"],
            ["today", "Today"],
            ["overdue", "Overdue"],
            ["upcoming", "Upcoming"],
            ["completed", "Completed"],
          ] as [TaskFilter, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setFilter(id)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-[10px] border px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors",
              filter === id
                ? "border-[#25231F] bg-[#25231F] text-[#FFFCF6]"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)] hover:text-[var(--foreground)]",
            )}
          >
            <span>{label}</span>
            <span
              className={cn(
                "text-[10px] tabular-nums",
                filter === id
                  ? "text-[#FFFCF6]/80"
                  : "text-[var(--muted-foreground)]",
              )}
            >
              {counts[id]}
            </span>
          </button>
        ))}
      </div>

      {/* Task List or Compact Empty/Error State */}
      {hasLoadError && localTasks.length === 0 ? (
        <ErrorState
          title="Could not load Tasks"
          description={
            errorMessage ??
            "The server could not load tasks right now. No tasks were deleted."
          }
          onRetry={() => router.refresh()}
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<CheckSquare className="h-4 w-4" />}
          title={
            filter === "all" ? "No pending tasks." : `No ${filter} tasks.`
          }
          description={
            isConsolidated
              ? "Add a task and select the destination company or Personal workspace to keep site follow-ups and deadlines organized."
              : `Create a task in ${activeWorkspace.name} with an optional due date, person, lead, or project link.`
          }
          actionLabel="Add Task"
          onAction={openAdd}
        />
      ) : (
        <>
          <Card className="divide-y divide-[var(--border)]">
            {paginatedTasks.map((t) => (
            <div
              key={t.id}
              className="flex flex-col gap-2.5 p-3.5 sm:flex-row sm:items-start sm:justify-between sm:p-4 transition-colors hover:bg-[var(--surface-subtle)]/55"
            >
              <div className="flex items-start gap-3 flex-1 min-w-0">
                <button
                  type="button"
                  onClick={() =>
                    handleStatusChange(
                      t,
                      t.status === "completed" ? "pending" : "completed",
                    )
                  }
                  aria-label={
                    t.status === "completed"
                      ? "Mark task pending"
                      : "Mark task completed"
                  }
                  className="mt-0.5 shrink-0 cursor-pointer"
                >
                  {t.status === "completed" ? (
                    <CheckCircle2 className="h-4.5 w-4.5 text-[var(--money-in-accent)]" />
                  ) : t.status === "in_progress" ? (
                    <Clock className="h-4.5 w-4.5 text-[var(--receivable-accent)]" />
                  ) : (
                    <Circle className="h-4.5 w-4.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]" />
                  )}
                </button>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={cn(
                        "text-sm font-medium",
                        t.status === "completed"
                          ? "line-through text-[var(--muted-foreground)]"
                          : "text-[var(--foreground)]",
                      )}
                    >
                      {t.title}
                    </span>
                    <Badge variant="outline" className="text-[10px]">
                      {t.workspaceName}
                    </Badge>
                  </div>

                  {t.description && (
                    <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                      {t.description}
                    </p>
                  )}

                  <div className="mt-1.5 flex flex-wrap items-center gap-2.5 text-[11px] text-[var(--muted-foreground)]">
                    {t.dueAt && (
                      <span className="tabular-nums">
                        Due{" "}
                        {new Date(t.dueAt).toLocaleDateString("en-IN", {
                          day: "numeric",
                          month: "short",
                        })}
                      </span>
                    )}
                    {t.personName && (
                      <span className="inline-flex items-center gap-1">
                        <User className="h-3 w-3" />
                        {t.personName}
                      </span>
                    )}
                    {t.leadName && (
                      <span className="inline-flex items-center gap-1">
                        <Target className="h-3 w-3" />
                        {t.leadName}
                      </span>
                    )}
                    {t.projectName && (
                      <span className="inline-flex items-center gap-1">
                        <FolderKanban className="h-3 w-3" />
                        {t.projectName}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 pl-7 sm:pl-0 shrink-0">
                <Badge
                  variant={
                    t.priority === "high"
                      ? "negative"
                      : t.priority === "medium"
                        ? "yellow"
                        : "positive"
                  }
                >
                  {t.priority}
                </Badge>
                <select
                  value={t.status}
                  onChange={(e) =>
                    handleStatusChange(t, e.target.value as TaskStatus)
                  }
                  aria-label="Task status"
                  className={cn(COMPACT_SELECT_CLASS, "h-8 text-[11px]")}
                >
                  {TASK_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {st.replace("_", " ")}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          ))}
          </Card>
          <TablePagination
            page={safeTaskPage}
            totalPages={totalTaskPages}
            totalItems={filtered.length}
            pageSize={TASKS_PAGE_SIZE}
            onPageChange={setPage}
            label="tasks"
          />
        </>
      )}

      {/* Add Task Dialog */}
      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader className="border-b border-[var(--border)] pb-3">
            <DialogTitle>Add Task</DialogTitle>
            <DialogDescription>
              Create an operational task linked to a company or Personal
              workspace.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreate} className="space-y-3.5 p-5 pt-4">
            <WorkspaceDestinationField
              id="add-task-workspace"
              label="Workspace *"
              value={targetWorkspaceId}
              onChange={handleWorkspaceChange}
            />

            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <label className="text-xs font-medium text-[var(--foreground)]">
                  Task Title *
                </label>
                <SpeakToFillButton
                  compact
                  prompt="Speak task title"
                  onTranscript={(spoken) =>
                    setTitle((prev) => mergeSpokenText(prev, spoken))
                  }
                />
              </div>
              <Input
                required
                autoFocus
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Enter task title"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                Description
              </label>
              <Textarea
                rows={2}
                placeholder="Optional checklist notes or context"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Due Date
                </label>
                <Input
                  type="datetime-local"
                  value={dueAt}
                  onChange={(e) => setDueAt(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Priority
                </label>
                <select
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as TaskPriority)}
                  className={SELECT_CONTROL_CLASS}
                >
                  {TASK_PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Status
                </label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as TaskStatus)}
                  className={SELECT_CONTROL_CLASS}
                >
                  {TASK_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s.replace("_", " ")}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Related Person (optional)
                </label>
                <select
                  disabled={!targetWorkspaceId}
                  value={personId}
                  onChange={(e) => setPersonId(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="">None</option>
                  {scopedPeople.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.fullName}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Related Lead (optional)
                </label>
                <select
                  disabled={!targetWorkspaceId}
                  value={leadId}
                  onChange={(e) => setLeadId(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="">None</option>
                  {scopedLeads.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.leadName}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Project (optional)
                </label>
                <select
                  disabled={!targetWorkspaceId}
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="">None</option>
                  {scopedProjects.map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {pr.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {err && (
              <p className="rounded-[12px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                {err}
              </p>
            )}

            <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setAddOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={saving}>
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save Task
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function TasksCacheSync({
  data,
  schemaPending,
  errorMessage,
}: {
  data: TaskRecord[];
  schemaPending: boolean;
  errorMessage?: string;
}) {
  return (
    <ModuleCacheSync
      moduleKey="tasks"
      data={data}
      schemaPending={schemaPending}
      errorMessage={errorMessage}
    />
  );
}

export function TasksCachedFallback() {
  const cached = useCachedModuleSnapshot<TaskRecord[]>("tasks");
  if (!cached) {
    return (
      <InlineRoutePendingState
        title="Tasks & Reminders"
        description="Loading pending operational tasks and due reminders..."
      />
    );
  }
  return (
    <>
      <BackgroundSyncBanner />
      <TasksManager
        initialTasks={cached.data}
        schemaPending={cached.schemaPending}
      />
    </>
  );
}
