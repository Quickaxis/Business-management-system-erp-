"use client";

import * as React from "react";
import Link from "next/link";
import {
  Building2,
  Check,
  ChevronsUpDown,
  Layers,
  Lock,
  Plus,
  User,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useWorkspace } from "@/context/workspace-context";
import { cn } from "@/lib/utils";
import type { Workspace } from "@/types/workspace";

function WorkspaceIcon({ workspace }: { workspace: Workspace }) {
  if (workspace.kind === "consolidated") {
    return (
      <Layers className="h-3.5 w-3.5 text-[#79591C]" strokeWidth={1.85} />
    );
  }
  if (workspace.kind === "personal") {
    return <User className="h-3.5 w-3.5 text-[#315A78]" strokeWidth={1.85} />;
  }
  return (
    <span
      className="h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-[var(--surface)]"
      style={{ backgroundColor: workspace.accentHex }}
    />
  );
}

export function WorkspaceSwitcher({ compact = false }: { compact?: boolean }) {
  const { workspaces, activeWorkspace, setActiveWorkspaceId } = useWorkspace();
  const [open, setOpen] = React.useState(false);

  const consolidated = workspaces.filter((w) => w.kind === "consolidated");
  const companies = workspaces.filter((w) => w.kind === "company");
  const personal = workspaces.filter((w) => w.kind === "personal");

  const isPersonal = activeWorkspace.kind === "personal";
  const isConsolidated = activeWorkspace.kind === "consolidated";

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex items-center justify-between gap-2 rounded-[10px] border px-2.5 py-1.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25231F]/25 cursor-pointer",
            isPersonal
              ? "border-[var(--net-border)] bg-[var(--net-bg)] text-[#25231F] hover:bg-[#d2e2f0]"
              : isConsolidated
                ? "border-[var(--border-strong)] bg-[var(--surface-subtle)] text-[var(--foreground)] hover:bg-[var(--surface-hover)]"
                : "border-[var(--border-strong)] bg-[var(--surface)] text-[var(--foreground)] hover:bg-[var(--surface-subtle)]",
            compact ? "w-full min-w-0 max-w-[235px]" : "min-w-[225px] max-w-[320px]",
          )}
          aria-label="Switch active workspace"
        >
          <span className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                "flex h-6 w-6 shrink-0 items-center justify-center rounded-md border",
                isPersonal
                  ? "border-[var(--net-border)] bg-[var(--surface)]"
                  : isConsolidated
                    ? "border-[var(--receivable-border)] bg-[var(--receivable-bg)]"
                    : "border-[var(--border)] bg-[var(--surface-subtle)]",
              )}
            >
              <WorkspaceIcon workspace={activeWorkspace} />
            </span>
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 min-w-0">
                <span className="truncate text-[13px] font-semibold leading-tight text-[var(--foreground)]">
                  {activeWorkspace.name}
                </span>
                {compact && isPersonal && (
                  <Lock className="h-3 w-3 shrink-0 text-[var(--net-text)]" />
                )}
              </span>
              {!compact && (
                <span className="block truncate text-[10px] font-medium text-[var(--muted-foreground)] leading-tight mt-0.5">
                  {isConsolidated
                    ? "Read-only consolidated companies"
                    : isPersonal
                      ? "Private personal finances · Isolated"
                      : activeWorkspace.businessType || "Active company"}
                </span>
              )}
            </span>
          </span>
          <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start" className="w-[min(320px,calc(100vw-24px))]">
        <DropdownMenuLabel>Consolidated Overview</DropdownMenuLabel>
        <DropdownMenuGroup>
          {consolidated.map((ws) => (
            <WorkspaceOption
              key={ws.id}
              workspace={ws}
              isSelected={ws.id === activeWorkspace.id}
              onSelect={() => {
                setActiveWorkspaceId(ws.id);
                setOpen(false);
              }}
            />
          ))}
        </DropdownMenuGroup>

        <DropdownMenuSeparator />
        <DropdownMenuLabel className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5">
            <Building2 className="h-3 w-3" />
            Companies ({companies.length})
          </span>
          <Link
            href="/companies"
            onClick={() => setOpen(false)}
            className="text-[10px] font-semibold normal-case tracking-normal text-[var(--foreground)] underline underline-offset-2"
          >
            Manage
          </Link>
        </DropdownMenuLabel>
        <DropdownMenuGroup>
          {companies.length === 0 ? (
            <DropdownMenuItem asChild>
              <Link
                href="/companies"
                onClick={() => setOpen(false)}
                className="text-xs text-[var(--muted-foreground)]"
              >
                <Plus className="h-3.5 w-3.5" />
                Add your first company workspace
              </Link>
            </DropdownMenuItem>
          ) : (
            companies.map((ws) => (
              <WorkspaceOption
                key={ws.id}
                workspace={ws}
                isSelected={ws.id === activeWorkspace.id}
                onSelect={() => {
                  setActiveWorkspaceId(ws.id);
                  setOpen(false);
                }}
              />
            ))
          )}
        </DropdownMenuGroup>

        <DropdownMenuSeparator />
        <DropdownMenuLabel className="flex items-center justify-between">
          <span>Personal</span>
          <span className="inline-flex items-center gap-1 text-[10px] font-medium normal-case tracking-normal text-[var(--net-text)]">
            <Lock className="h-2.5 w-2.5" />
            Isolated
          </span>
        </DropdownMenuLabel>
        <DropdownMenuGroup>
          {personal.map((ws) => (
            <WorkspaceOption
              key={ws.id}
              workspace={ws}
              isSelected={ws.id === activeWorkspace.id}
              onSelect={() => {
                setActiveWorkspaceId(ws.id);
                setOpen(false);
              }}
            />
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function WorkspaceOption({
  workspace,
  isSelected,
  onSelect,
}: {
  workspace: Workspace;
  isSelected: boolean;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem
      onSelect={onSelect}
      className={cn(
        "flex items-center justify-between gap-2 py-2",
        isSelected && "bg-[var(--surface-subtle)] text-[var(--foreground)]",
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--surface)]">
          <WorkspaceIcon workspace={workspace} />
        </div>
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-[var(--foreground)]">
            {workspace.name}
          </div>
          <div className="truncate text-[11px] text-[var(--muted-foreground)]">
            {workspace.industryOrSubtitle}
          </div>
        </div>
      </div>
      {isSelected && <Check className="h-4 w-4 shrink-0 text-[var(--foreground)]" />}
    </DropdownMenuItem>
  );
}
