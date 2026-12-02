"use client";

import * as React from "react";
import { Building2, User } from "lucide-react";
import { useWorkspace } from "@/context/workspace-context";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import type { Workspace } from "@/types/workspace";

export function resolveDefaultDestinationWorkspaceId(
  workspaces: Workspace[],
  activeWorkspace: Workspace,
): string {
  if (activeWorkspace.kind !== "consolidated") {
    return activeWorkspace.id;
  }
  return (
    workspaces.find((w) => w.kind === "personal" && w.status !== "suspended")
      ?.id ??
    workspaces.find((w) => w.kind === "company" && w.status !== "suspended")
      ?.id ??
    workspaces.find((w) => w.kind !== "consolidated")?.id ??
    ""
  );
}

interface WorkspaceDestinationFieldProps {
  value: string;
  onChange: (workspaceId: string) => void;
  label?: string;
  disabled?: boolean;
  allowChangeWhenScoped?: boolean;
  id?: string;
}

/**
 * Consistent Business OS source/company selector across creation forms:
 * - In the unified "All Activity" experience, defaults to "General" (personal workspace ID)
 *   and makes choosing a specific company optional.
 * - In a scoped view, preselects that workspace.
 */
export function WorkspaceDestinationField({
  value,
  onChange,
  label = "Source / Company (Optional)",
  disabled = false,
  allowChangeWhenScoped = true,
  id = "workspace-destination",
}: WorkspaceDestinationFieldProps) {
  const { workspaces, activeWorkspace } = useWorkspace();
  const [changingExplicitly, setChangingExplicitly] = React.useState(false);

  const selectableWorkspaces = React.useMemo(() => {
    const list = workspaces.filter((w) => w.kind !== "consolidated");
    return [
      ...list.filter((w) => w.kind === "personal"),
      ...list.filter((w) => w.kind === "company"),
    ];
  }, [workspaces]);

  const isConsolidated = activeWorkspace.kind === "consolidated";
  const selectedWorkspace: Workspace | undefined = selectableWorkspaces.find(
    (w) => w.id === value,
  );

  const showSelect = isConsolidated || changingExplicitly || !selectedWorkspace;

  return (
    <div
      className={cn(
        "rounded-[12px] border px-3 py-2.5 space-y-2",
        selectedWorkspace?.kind === "personal"
          ? "border-[var(--net-border)] bg-[var(--net-bg)]/45"
          : "border-[var(--border)] bg-[var(--surface-subtle)]/75",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          htmlFor={id}
          className="flex items-center gap-1.5 text-xs font-semibold text-[var(--foreground)]"
        >
          {selectedWorkspace?.kind === "personal" ? (
            <User className="h-3.5 w-3.5 text-[var(--net-accent)]" />
          ) : (
            <Building2 className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
          )}
          <span>{label}</span>
        </label>

        {!isConsolidated && allowChangeWhenScoped && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => setChangingExplicitly((prev) => !prev)}
            className="text-[11px] font-medium text-[var(--net-text)] hover:underline cursor-pointer disabled:opacity-50"
          >
            {changingExplicitly ? "Use active scope" : "Change source"}
          </button>
        )}
      </div>

      {showSelect ? (
        <select
          id={id}
          required
          disabled={disabled}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={SELECT_CONTROL_CLASS}
        >
          {!selectedWorkspace && <option value="">Select source...</option>}
          {selectableWorkspaces.map((ws) => (
            <option key={ws.id} value={ws.id}>
              {ws.kind === "personal" ? "General (Personal)" : ws.name}
            </option>
          ))}
        </select>
      ) : (
        <div className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs">
          <span className="flex items-center gap-2 font-semibold text-[var(--foreground)]">
            {selectedWorkspace.kind === "personal" ? (
              <User className="h-3.5 w-3.5 text-[var(--net-accent)]" />
            ) : (
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: selectedWorkspace.accentHex }}
              />
            )}
            {selectedWorkspace.kind === "personal"
              ? "General"
              : selectedWorkspace.name}
          </span>
          <span className="text-[11px] font-medium text-[var(--muted-foreground)]">
            {selectedWorkspace.kind === "personal" ? "General" : "Company"}
          </span>
        </div>
      )}

      {selectedWorkspace && (
        <div className="flex items-center justify-between text-[11px] text-[var(--muted-foreground)]">
          <span>
            Saving to:{" "}
            <strong className="font-semibold text-[var(--foreground)]">
              {selectedWorkspace.kind === "personal"
                ? "General"
                : selectedWorkspace.name}
            </strong>
          </span>
        </div>
      )}
    </div>
  );
}
