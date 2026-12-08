"use client";

import * as React from "react";
import { FolderKanban, Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { getSafeClientActionError } from "@/lib/actions/action-error-utils";
import { createProjectAction } from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import { PROJECT_STATUSES } from "@/lib/validation/business-constants";
import type { Workspace } from "@/types/workspace";

export interface ProjectOption {
  id: string;
  workspaceId: string;
  name: string;
  status?: string;
}

const PROJECT_STATUS_LABELS: Record<
  (typeof PROJECT_STATUSES)[number],
  string
> = {
  planning: "Planning",
  active: "Active",
  on_hold: "On Hold",
  completed: "Completed",
  cancelled: "Cancelled",
};

export function filterProjectsForWorkspace<T extends ProjectOption>(
  projects: T[],
  workspaceId: string,
): T[] {
  if (!workspaceId) return [];
  return projects.filter((p) => p.workspaceId === workspaceId);
}

export function resolveProjectSelectionOnWorkspaceChange<
  T extends ProjectOption,
>(
  projects: T[],
  nextWorkspaceId: string,
  currentProjectId: string,
): string {
  if (!nextWorkspaceId || !currentProjectId) return "";
  const stillValid = projects.some(
    (p) => p.id === currentProjectId && p.workspaceId === nextWorkspaceId,
  );
  return stillValid ? currentProjectId : "";
}

interface ProjectSelectorFieldProps {
  id?: string;
  label?: string;
  workspaceId: string;
  workspaces?: Workspace[];
  projects: ProjectOption[];
  value: string;
  onChange: (projectId: string) => void;
  onProjectCreated?: (project: ProjectOption) => void;
  disabled?: boolean;
  loading?: boolean;
}

export function ProjectSelectorField({
  id = "project-selector",
  label = "Related Project (optional)",
  workspaceId,
  workspaces = [],
  projects,
  value,
  onChange,
  onProjectCreated,
  disabled = false,
  loading = false,
}: ProjectSelectorFieldProps) {
  const [localAddedProjects, setLocalAddedProjects] = React.useState<
    ProjectOption[]
  >([]);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [name, setName] = React.useState("");
  const [status, setStatus] =
    React.useState<(typeof PROJECT_STATUSES)[number]>("active");
  const [description, setDescription] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);

  const mergedProjects = React.useMemo(() => {
    const byId = new Map<string, ProjectOption>();
    for (const p of projects) {
      byId.set(p.id, p);
    }
    for (const p of localAddedProjects) {
      if (!byId.has(p.id)) {
        byId.set(p.id, p);
      }
    }
    return Array.from(byId.values());
  }, [projects, localAddedProjects]);

  const workspaceProjects = React.useMemo(
    () => filterProjectsForWorkspace(mergedProjects, workspaceId),
    [mergedProjects, workspaceId],
  );

  const selectedWorkspace = React.useMemo(
    () => workspaces.find((w) => w.id === workspaceId) ?? null,
    [workspaces, workspaceId],
  );

  // Clear incompatible selection if workspace changes and current project doesn't belong to it
  React.useEffect(() => {
    if (!value) return;
    if (
      !workspaceId ||
      !workspaceProjects.some((p) => p.id === value)
    ) {
      onChange("");
    }
  }, [workspaceId, value, workspaceProjects, onChange]);

  function openCreateModal() {
    if (!workspaceId || disabled) return;
    setName("");
    setStatus("active");
    setDescription("");
    setErr(null);
    setCreateOpen(true);
  }

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (saving || !workspaceId) return;

    const trimmedName = name.trim();
    if (trimmedName.length < 2) {
      setErr("Project name must be at least 2 characters.");
      return;
    }

    setSaving(true);
    setErr(null);
    try {
      const res = await createProjectAction({
        workspaceId,
        name: trimmedName,
        status,
        description: description.trim() || undefined,
      });

      if (res.status === "error" || !res.data) {
        setErr(res.message ?? "Unable to create project.");
        return;
      }

      const created: ProjectOption = {
        id: res.data.id,
        workspaceId: res.data.workspaceId,
        name: res.data.name,
        status: res.data.status,
      };

      setLocalAddedProjects((prev) => [
        created,
        ...prev.filter((p) => p.id !== created.id),
      ]);
      onProjectCreated?.(created);
      onChange(created.id);
      invalidateModulesForDomain("project");
      setCreateOpen(false);
    } catch (error) {
      setErr(
        getSafeClientActionError(error, "Unable to create project.").message,
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={id}
            className="text-xs font-medium text-[var(--foreground)]"
          >
            {label}
          </label>
          {workspaceId && workspaceProjects.length > 0 && !disabled && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--primary)] hover:underline cursor-pointer"
            >
              <Plus className="h-3 w-3" />
              New project
            </button>
          )}
        </div>

        {!workspaceId ? (
          <div className="flex h-9 items-center rounded-[12px] border border-dashed border-[var(--border)] bg-[var(--surface-subtle)]/50 px-3 text-[11px] text-[var(--muted-foreground)]">
            Select a company or workspace first
          </div>
        ) : loading ? (
          <div className="flex h-9 items-center gap-2 rounded-[12px] border border-[var(--border)] bg-[var(--surface-subtle)]/50 px-3 text-[11px] text-[var(--muted-foreground)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Loading company projects...
          </div>
        ) : workspaceProjects.length > 0 ? (
          <select
            id={id}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            disabled={disabled}
            className={SELECT_CONTROL_CLASS}
          >
            <option value="">None</option>
            {workspaceProjects.map((pr) => (
              <option key={pr.id} value={pr.id}>
                {pr.name}
              </option>
            ))}
          </select>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)]/55 px-3 py-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
              <FolderKanban className="h-3.5 w-3.5 text-[var(--primary)]" />
              No projects in this company yet
            </span>
            <button
              type="button"
              onClick={openCreateModal}
              disabled={disabled}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-2.5 py-1 text-[11px] font-semibold text-[var(--primary-foreground)] transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              <Plus className="h-3 w-3" />
              Create your first project
            </button>
          </div>
        )}
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <FolderKanban className="h-4 w-4 text-[var(--primary)]" />
              New Project
            </DialogTitle>
            <DialogDescription>
              Create a project under{" "}
              <span className="font-semibold text-[var(--foreground)]">
                {selectedWorkspace?.name ?? "the selected company"}
              </span>{" "}
              and link it right away.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateProject} className="space-y-3 pt-1">
            {selectedWorkspace && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--muted-foreground)]">
                  Company / Workspace
                </label>
                <div className="flex h-9 items-center rounded-[12px] border border-[var(--border)] bg-[var(--surface-subtle)] px-3 text-xs font-semibold text-[var(--foreground)]">
                  {selectedWorkspace.name}
                </div>
              </div>
            )}

            <div className="space-y-1">
              <label
                htmlFor={`${id}-new-name`}
                className="text-xs font-medium text-[var(--foreground)]"
              >
                Project Name *
              </label>
              <Input
                id={`${id}-new-name`}
                required
                placeholder="e.g., ERP Development, Client Website"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor={`${id}-new-status`}
                className="text-xs font-medium text-[var(--foreground)]"
              >
                Status
              </label>
              <select
                id={`${id}-new-status`}
                value={status}
                onChange={(e) =>
                  setStatus(
                    e.target.value as (typeof PROJECT_STATUSES)[number],
                  )
                }
                className={SELECT_CONTROL_CLASS}
              >
                {PROJECT_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {PROJECT_STATUS_LABELS[st]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor={`${id}-new-description`}
                className="text-xs font-medium text-[var(--foreground)]"
              >
                Description (optional)
              </label>
              <textarea
                id={`${id}-new-description`}
                rows={2}
                placeholder="Brief scope or notes..."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full rounded-[12px] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--primary)] focus:outline-none"
              />
            </div>

            {err && (
              <p className="rounded-[10px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                {err}
              </p>
            )}

            <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCreateOpen(false)}
                disabled={saving}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={saving}>
                {saving ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Creating...
                  </>
                ) : (
                  "Create & Select Project"
                )}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

