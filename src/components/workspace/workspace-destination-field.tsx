"use client";

import * as React from "react";
import { ChevronDown, ChevronUp, Tag } from "lucide-react";
import { useWorkspace } from "@/context/workspace-context";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import type { Workspace } from "@/types/workspace";

interface WorkspaceDestinationFieldProps {
  value: string;
  onChange: (workspaceId: string) => void;
  label?: string;
  disabled?: boolean;
  allowChangeWhenScoped?: boolean;
  id?: string;
}

/** Source is optional attribution. General is the default for personal entries. */
export function WorkspaceDestinationField({
  value,
  onChange,
  label = "Source",
  disabled = false,
  allowChangeWhenScoped = true,
  id = "record-source",
}: WorkspaceDestinationFieldProps) {
  const { workspaces, activeWorkspace, isSupportMode } = useWorkspace();
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const selectableWorkspaces = React.useMemo(
    () =>
      workspaces.filter(
        (workspace) =>
          workspace.kind !== "consolidated" &&
          workspace.status !== "suspended",
      ),
    [workspaces],
  );
  const generalWorkspace = selectableWorkspaces.find(
    (workspace) => workspace.kind === "personal",
  );
  const defaultWorkspace: Workspace | undefined = isSupportMode
    ? activeWorkspace
    : generalWorkspace ??
      selectableWorkspaces.find((workspace) => workspace.kind === "company");
  const resolvedId = value || defaultWorkspace?.id || "";
  const selectedWorkspace = selectableWorkspaces.find(
    (workspace) => workspace.id === resolvedId,
  );

  React.useEffect(() => {
    if (!value && defaultWorkspace?.id && !disabled) {
      onChange(defaultWorkspace.id);
    }
  }, [value, defaultWorkspace?.id, disabled, onChange]);

  const sourceName =
    selectedWorkspace?.kind === "personal"
      ? "General"
      : selectedWorkspace?.name ?? "Unassigned";

  return (
    <div
      className={cn(
        "rounded-[10px] border border-[var(--border)] bg-[var(--surface-subtle)]/65 px-3 py-2",
        disabled && "opacity-60",
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Tag className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
          <span className="text-[11px] text-[var(--muted-foreground)]">{label}</span>
          <span className="truncate rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[11px] font-semibold text-[var(--foreground)]">
            {sourceName}
          </span>
        </div>
        {allowChangeWhenScoped && selectableWorkspaces.length > 1 && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => setPickerOpen((open) => !open)}
            className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)] disabled:cursor-not-allowed"
            aria-expanded={pickerOpen}
            aria-controls={id}
          >
            Change
            {pickerOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
        )}
      </div>
      {pickerOpen && (
        <select
          id={id}
          disabled={disabled}
          value={resolvedId}
          onChange={(event) => {
            onChange(event.target.value);
            setPickerOpen(false);
          }}
          className={cn(SELECT_CONTROL_CLASS, "mt-2")}
        >
          {generalWorkspace && <option value={generalWorkspace.id}>General</option>}
          {selectableWorkspaces
            .filter((workspace) => workspace.kind === "company")
            .map((workspace) => (
              <option key={workspace.id} value={workspace.id}>{workspace.name}</option>
            ))}
        </select>
      )}
    </div>
  );
}
