"use client";

import * as React from "react";
import { Building2, Check, ChevronDown, Search, User } from "lucide-react";
import { BizFlowBottomSheet } from "@/components/ui/bizflow-bottom-sheet";
import { useWorkspace } from "@/context/workspace-context";
import { prepareSelectableWorkspaces } from "@/lib/workspace/workspace-list-utils";
import { cn } from "@/lib/utils";
import type { Workspace } from "@/types/workspace";

const RECENT_WORKSPACES_KEY = "bizflow.recent_workspaces";

function readRecentWorkspaceIds(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(RECENT_WORKSPACES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}

export function recordRecentWorkspaceId(workspaceId: string): void {
  if (typeof window === "undefined" || !workspaceId) return;
  try {
    const existing = readRecentWorkspaceIds().filter((id) => id !== workspaceId);
    const next = [workspaceId, ...existing].slice(0, 5);
    window.localStorage.setItem(RECENT_WORKSPACES_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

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
  compact?: boolean;
}

/**
 * Custom BizFlow-styled searchable Company / Workspace bottom sheet selector.
 * Portal-mounted to document.body so it never clips inside parent modals.
 */
export function WorkspaceDestinationField({
  value,
  onChange,
  label = "Company / Source",
  disabled = false,
  allowChangeWhenScoped = true,
  id = "workspace-destination",
  compact = false,
}: WorkspaceDestinationFieldProps) {
  const { workspaces, activeWorkspace } = useWorkspace();
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const [recentIds, setRecentIds] = React.useState<string[]>([]);

  const selectableItems = React.useMemo(
    () => prepareSelectableWorkspaces(workspaces),
    [workspaces],
  );

  const orderedItems = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = q
      ? selectableItems.filter((item) =>
          item.displayName.toLowerCase().includes(q),
        )
      : selectableItems;

    if (q || recentIds.length === 0) return filtered;

    const recentRank = new Map<string, number>();
    recentIds.forEach((rid, idx) => recentRank.set(rid, idx));

    return [...filtered].sort((a, b) => {
      const ra = recentRank.get(a.workspace.id);
      const rb = recentRank.get(b.workspace.id);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return 0;
    });
  }, [selectableItems, search, recentIds]);

  const isConsolidated = activeWorkspace.kind === "consolidated";
  const selectedItem = selectableItems.find(
    (item) => item.workspace.id === value,
  );
  const canChange = isConsolidated || allowChangeWhenScoped || !selectedItem;

  const selectedLabel = selectedItem?.displayName ?? "Select company...";
  const isPersonalSelected = selectedItem?.workspace.kind === "personal";

  const sheetPortal = (
    <BizFlowBottomSheet
      open={sheetOpen}
      onClose={() => setSheetOpen(false)}
      title="Select Company / Workspace"
      ariaLabel="Select Company or Workspace"
      closeAriaLabel="Close company selector"
      overlayId={`${id}-workspace-sheet`}
      maxHeightClassName="max-h-[85dvh]"
      scrollContainerClassName="px-4 pt-1 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] space-y-1.5"
      fixedSubheader={
        <div className="px-4 pt-3 pb-2">
          <div className="flex items-center gap-2 rounded-xl border border-[#e5ded2] bg-white px-3 py-2">
            <Search className="h-4 w-4 shrink-0 text-[#8a8275]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search company or workspace..."
              className="w-full bg-transparent text-xs text-[#191a17] placeholder:text-[#9c9487] focus:outline-none"
            />
          </div>
        </div>
      }
    >
      {orderedItems.length === 0 ? (
        <p className="py-6 text-center text-xs text-[#7c7569]">
          No matching companies found.
        </p>
      ) : (
        orderedItems.map((item) => {
          const ws = item.workspace;
          const isSelected = ws.id === value;
          const isRecent = !search.trim() && recentIds.includes(ws.id);
          return (
            <button
              key={ws.id}
              type="button"
              onClick={() => {
                recordRecentWorkspaceId(ws.id);
                onChange(ws.id);
                setSheetOpen(false);
              }}
              className={cn(
                "flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors cursor-pointer",
                isSelected
                  ? "border-[#5b4ce6] bg-[#f1efff]"
                  : "border-[#e8e1d5] bg-white hover:bg-[#f5f0e8]",
              )}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <span
                  className={cn(
                    "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
                    ws.kind === "personal"
                      ? "bg-[var(--net-bg)] text-[var(--net-accent)]"
                      : "bg-[#f3eee5] text-[#4d4940]",
                  )}
                >
                  {ws.kind === "personal" ? (
                    <User className="h-4 w-4" />
                  ) : (
                    <Building2 className="h-4 w-4" />
                  )}
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-xs font-semibold text-[#191a17]">
                    {item.displayName}
                  </span>
                  <span className="block text-[10px] text-[#7c7569]">
                    {isRecent && ws.kind !== "personal"
                      ? "Recently used"
                      : item.subtitle}
                  </span>
                </span>
              </span>
              {isSelected && (
                <Check className="h-4 w-4 shrink-0 text-[#5b4ce6]" />
              )}
            </button>
          );
        })
      )}
    </BizFlowBottomSheet>
  );

  return (
    <>
      <button
        id={id}
        type="button"
        disabled={disabled || !canChange}
        onClick={() => {
          setSearch("");
          setRecentIds(readRecentWorkspaceIds());
          setSheetOpen(true);
        }}
        className={cn(
          "flex w-full items-center justify-between gap-2 rounded-xl border border-[#e5ded2] bg-white px-3 text-left transition-colors hover:border-[#cfc4b2] disabled:opacity-60",
          canChange && !disabled ? "cursor-pointer" : "cursor-default",
          compact ? "py-1.5" : "py-2",
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg",
              isPersonalSelected
                ? "bg-[var(--net-bg)] text-[var(--net-accent)]"
                : "bg-[#f3eee5] text-[#5c574d]",
            )}
          >
            {isPersonalSelected ? (
              <User className="h-3.5 w-3.5" />
            ) : (
              <Building2 className="h-3.5 w-3.5" />
            )}
          </span>
          <span className="min-w-0">
            <span className="block text-[10px] font-medium uppercase tracking-wide text-[#7c7569]">
              {label}
            </span>
            <span className="block truncate text-xs font-semibold text-[#191a17]">
              {selectedLabel}
            </span>
          </span>
        </span>
        {canChange && !disabled && (
          <ChevronDown className="h-4 w-4 shrink-0 text-[#7c7569]" />
        )}
      </button>

      {sheetPortal}
    </>
  );
}
