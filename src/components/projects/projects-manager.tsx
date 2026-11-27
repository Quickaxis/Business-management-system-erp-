"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { FolderKanban, Loader2, MapPin, Plus } from "lucide-react";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspace } from "@/context/workspace-context";
import { WorkspaceDestinationField } from "@/components/workspace/workspace-destination-field";
import { createProjectAction } from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { formatCurrency } from "@/lib/format";
import {
  MODULE_ICON_TONES,
  SELECT_CONTROL_CLASS,
} from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import { PROJECT_STATUSES } from "@/lib/validation/business-constants";
import type { ProjectRecord, ProjectStatus } from "@/types/workspace";

export function ProjectsManager({
  initialProjects,
  schemaPending,
  errorMessage,
}: {
  initialProjects: ProjectRecord[];
  schemaPending: boolean;
  errorMessage?: string;
}) {
  const router = useRouter();
  const { workspaces, activeWorkspace, scopedWorkspaceIds } = useWorkspace();
  const hasLoadError = schemaPending || Boolean(errorMessage);

  const [optimisticProjects, setOptimisticProjects] = React.useState<
    ProjectRecord[]
  >([]);
  const localProjects = React.useMemo(() => {
    const scopeSet = new Set(scopedWorkspaceIds);
    const existingIds = new Set(initialProjects.map((p) => p.id));
    return [
      ...optimisticProjects.filter(
        (p) => !existingIds.has(p.id) && scopeSet.has(p.workspaceId),
      ),
      ...initialProjects,
    ];
  }, [initialProjects, optimisticProjects, scopedWorkspaceIds]);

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

  const [addOpen, setAddOpen] = React.useState(false);
  const [targetWorkspaceId, setTargetWorkspaceId] = React.useState("");
  const [name, setName] = React.useState("");
  const [location, setLocation] = React.useState("");
  const [status, setStatus] = React.useState<ProjectStatus>("active");
  const [budget, setBudget] = React.useState("");
  const [startDate, setStartDate] = React.useState("");
  const [expectedCompletionDate, setExpectedCompletionDate] =
    React.useState("");
  const [description, setDescription] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);

  function openAdd() {
    setTargetWorkspaceId(
      activeWorkspace.kind === "consolidated" ? "" : activeWorkspace.id,
    );
    setErr(null);
    setAddOpen(true);
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (!targetWorkspaceId) {
      setErr("Choose a company or Personal workspace.");
      return;
    }
    setSaving(true);
    setErr(null);
    const res = await createProjectAction({
      workspaceId: targetWorkspaceId,
      name,
      location,
      status,
      budget: budget ? Number(budget) : undefined,
      startDate,
      expectedCompletionDate,
      description,
    });
    setSaving(false);
    if (res.status === "error") {
      setErr(res.message ?? "Unable to save project.");
      return;
    }
    const targetWs = workspaces.find((w) => w.id === targetWorkspaceId);
    const optimisticId =
      (res.data as { id?: string } | undefined)?.id ?? `temp-${Date.now()}`;
    setOptimisticProjects((prev) => [
      {
        id: optimisticId,
        workspaceId: targetWorkspaceId,
        workspaceName: targetWs?.name ?? "Workspace",
        name: name.trim(),
        location: location.trim() || null,
        description: description.trim() || null,
        status,
        startDate: startDate || null,
        expectedCompletionDate: expectedCompletionDate || null,
        budget: budget ? Number(budget) : null,
        totalInflow: 0,
        totalOutflow: 0,
        pendingInflow: 0,
        pendingOutflow: 0,
        taskCount: 0,
        createdAt: new Date().toISOString(),
      },
      ...prev,
    ]);
    setName("");
    setLocation("");
    setBudget("");
    setStartDate("");
    setExpectedCompletionDate("");
    setDescription("");
    setAddOpen(false);
    invalidateModulesForDomain("project");
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div
            className={cn(
              "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border",
              MODULE_ICON_TONES.projects,
            )}
          >
            <FolderKanban className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
                Projects
              </h1>
              <Badge variant="info">{localProjects.length}</Badge>
            </div>
            <p className="mt-1 text-xs sm:text-sm text-[var(--muted-foreground)]">
              Track project budgets against actual linked transactions in{" "}
              {activeWorkspace.name}.
            </p>
          </div>
        </div>

        <Button size="sm" onClick={openAdd} className="self-start">
          <Plus className="h-4 w-4" />
          New Project
        </Button>
      </div>

      {hasLoadError && (
        <SchemaPendingNotice
          moduleName="Projects"
          schemaPending={schemaPending}
          errorMessage={errorMessage}
          onRetry={() => router.refresh()}
        />
      )}

      {hasLoadError && localProjects.length === 0 ? (
        <ErrorState
          title="Could not load Projects"
          description={
            errorMessage ??
            "The server could not fetch projects right now. No projects were deleted."
          }
          onRetry={() => router.refresh()}
        />
      ) : localProjects.length === 0 ? (
        <EmptyState
          icon={<FolderKanban className="h-5 w-5" />}
          title="No projects in this workspace yet."
          description="Group payments, tasks, and notes around a site or engagement to monitor budget vs. cash flow."
          actionLabel="New Project"
          onAction={openAdd}
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {localProjects.map((p) => (
            <Card key={p.id} className="p-5 space-y-3.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-base font-semibold text-[var(--foreground)]">
                    {p.name}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[var(--muted-foreground)]">
                    <span>{p.workspaceName}</span>
                    {p.location && (
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="h-3 w-3" />
                        {p.location}
                      </span>
                    )}
                  </div>
                </div>
                <Badge variant="info">{p.status.replace("_", " ")}</Badge>
              </div>

              {p.description && (
                <p className="text-xs text-[var(--muted-foreground)] line-clamp-2">
                  {p.description}
                </p>
              )}

              <div className="grid grid-cols-3 gap-2 rounded-xl border border-[var(--net-border)] bg-[var(--net-bg)]/45 p-3 text-xs tabular-nums">
                <div>
                  <div className="text-[10px] text-[var(--net-text)]/80">Budget</div>
                  <div className="font-semibold text-[var(--net-text)]">
                    {p.budget !== null ? formatCurrency(p.budget) : "—"}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[var(--muted-foreground)]">Actual In</div>
                  <div className="font-semibold text-[var(--money-in-text)]">
                    {formatCurrency(p.totalInflow)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[var(--muted-foreground)]">Actual Out</div>
                  <div className="font-semibold text-[var(--money-out-text)]">
                    {formatCurrency(p.totalOutflow)}
                  </div>
                </div>
              </div>

              {(p.pendingInflow > 0 || p.pendingOutflow > 0) && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--pending-border)] bg-[var(--pending-bg)] px-2.5 py-1.5 text-[11px] text-[var(--pending-text)] tabular-nums">
                  <span>Pending (not completed)</span>
                  <span>
                    In: {formatCurrency(p.pendingInflow)} · Out:{" "}
                    {formatCurrency(p.pendingOutflow)}
                  </span>
                </div>
              )}

              <div className="flex items-center justify-between text-[11px] text-[var(--muted-foreground)] border-t border-[var(--border)] pt-2.5">
                <span>
                  {p.taskCount} linked {p.taskCount === 1 ? "task" : "tasks"}
                </span>
                <span>
                  {p.expectedCompletionDate
                    ? `Target: ${p.expectedCompletionDate}`
                    : "No target date"}
                </span>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader className="border-b border-[var(--border)] pb-3">
            <DialogTitle>New Project</DialogTitle>
            <DialogDescription>
              Totals are computed automatically from linked transactions.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreate} className="space-y-3.5 p-5 pt-4">
            <WorkspaceDestinationField
              id="add-project-workspace"
              label="Workspace *"
              value={targetWorkspaceId}
              onChange={setTargetWorkspaceId}
            />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Project Name *
                </label>
                <Input
                  required
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Enter project name"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Location
                </label>
                <Input
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="Enter location"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Budget (₹)
                </label>
                <Input
                  type="number"
                  min="0"
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Status
                </label>
                <select
                  value={status}
                  onChange={(e) =>
                    setStatus(e.target.value as ProjectStatus)
                  }
                  className={SELECT_CONTROL_CLASS}
                >
                  {PROJECT_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s.replace("_", " ")}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Start Date
                </label>
                <Input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
                  Target Completion
                </label>
                <Input
                  type="date"
                  value={expectedCompletionDate}
                  onChange={(e) => setExpectedCompletionDate(e.target.value)}
                />
              </div>
            </div>
            <Textarea
              rows={2}
              placeholder="Project scope or notes"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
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
                Create Project
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function ProjectsCacheSync({
  data,
  schemaPending,
  errorMessage,
}: {
  data: ProjectRecord[];
  schemaPending: boolean;
  errorMessage?: string;
}) {
  return (
    <ModuleCacheSync
      moduleKey="projects"
      data={data}
      schemaPending={schemaPending}
      errorMessage={errorMessage}
    />
  );
}

export function ProjectsCachedFallback() {
  const cached = useCachedModuleSnapshot<ProjectRecord[]>("projects");
  if (!cached) {
    return (
      <InlineRoutePendingState
        title="Projects & Sites"
        description="Loading project financials and site trackers..."
      />
    );
  }
  return (
    <>
      <BackgroundSyncBanner />
      <ProjectsManager
        initialProjects={cached.data}
        schemaPending={cached.schemaPending}
      />
    </>
  );
}

