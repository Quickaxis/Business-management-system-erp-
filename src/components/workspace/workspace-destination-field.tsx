"use client";

import * as React from "react";
import { Building2, Layers, Lock, User } from "lucide-react";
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

/**
 * Enforces consistent Business OS workspace selection rules across every creation form:
 * - In "All Companies" (read-only consolidated scope), forces explicit destination selection first.
 * - In an individual Company or Personal scope, preselects that workspace and displays it clearly
 *   without making the owner re-pick it on every form, while allowing deliberate changes if needed.
 */
export function WorkspaceDestinationField({
  value,
  onChange,
  label = "Destination Workspace *",
  disabled = false,
  allowChangeWhenScoped = true,
  id = "workspace-destination",
}: WorkspaceDestinationFieldProps) {
  const { workspaces, activeWorkspace } = useWorkspace();
  const [changingExplicitly, setChangingExplicitly] = React.useState(false);

  const selectableWorkspaces = React.useMemo(
    () => workspaces.filter((w) => w.kind !== "consolidated"),
    [workspaces],
  );

  const isConsolidated = activeWorkspace.kind === "consolidated";
  const selectedWorkspace: Workspace | undefined = selectableWorkspaces.find(
    (w) => w.id === value,
  );

  const showSelect = isConsolidated || changingExplicitly || !selectedWorkspace;

  return (
    <div
      className={cn(
        "rounded-[12px] border px-3 py-2.5 space-y-2",
        isConsolidated && !selectedWorkspace
          ? "border-[var(--receivable-border)] bg-[var(--receivable-bg)]/60"
          : selectedWorkspace?.kind === "personal"
            ? "border-[var(--net-border)] bg-[var(--net-bg)]/45"
            : "border-[var(--border)] bg-[var(--surface-subtle)]/75",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          htmlFor={id}
          className="flex items-center gap-1.5 text-xs font-semibold text-[var(--foreground)]"
        >
          {isConsolidated ? (
            <Layers className="h-3.5 w-3.5 text-[var(--receivable-accent)]" />
          ) : selectedWorkspace?.kind === "personal" ? (
            <Lock className="h-3.5 w-3.5 text-[var(--net-accent)]" />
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
            {changingExplicitly ? "Use active scope" : "Change workspace"}
          </button>
        )}
      </div>

      {isConsolidated && !selectedWorkspace && (
        <p className="text-[11px] leading-relaxed text-[var(--receivable-text)]">
          All Companies is a read-only consolidated view. Choose a company or
          Personal workspace for this record.
        </p>
      )}

      {showSelect ? (
        <select
          id={id}
          required
          disabled={disabled}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={SELECT_CONTROL_CLASS}
        >
          <option value="">Choose company or Personal workspace...</option>
          {selectableWorkspaces.map((ws) => (
            <option key={ws.id} value={ws.id}>
              {ws.kind === "personal"
                ? `${ws.name} (Personal · Isolated)`
                : ws.name}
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
            {selectedWorkspace.name}
          </span>
          <span className="text-[11px] font-medium text-[var(--muted-foreground)]">
            {selectedWorkspace.kind === "personal"
              ? "Personal · Isolated"
              : "Active Company"}
          </span>
        </div>
      )}

      {selectedWorkspace && (
        <div className="flex items-center justify-between text-[11px] text-[var(--muted-foreground)]">
          <span>
            Saving to:{" "}
            <strong className="font-semibold text-[var(--foreground)]">
              {selectedWorkspace.name}
            </strong>
          </span>
          {selectedWorkspace.kind === "personal" && (
            <span className="text-[var(--net-text)] font-medium">
              Excluded from All Companies
            </span>
          )}
        </div>
      )}
    </div>
  );
}

