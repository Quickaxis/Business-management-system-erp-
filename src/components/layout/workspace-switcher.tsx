"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Building2,
  Check,
  ChevronsUpDown,
  Layers,
  Lock,
  Plus,
  Search,
  ShieldCheck,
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
import { enterPlatformSupportWorkspaceAction } from "@/lib/actions/super-admin-actions";
import { cn } from "@/lib/utils";
import type { Workspace } from "@/types/workspace";

function getWorkspaceInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "WS";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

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
    <span className="text-[10px] font-bold tracking-tight text-violet-700">
      {getWorkspaceInitials(workspace.name)}
    </span>
  );
}

export function WorkspaceSwitcher({ compact = false }: { compact?: boolean }) {
  const router = useRouter();
  const {
    workspaces,
    platformWorkspaces,
    activeWorkspace,
    setActiveWorkspaceId,
    isPlatformSuperAdmin,
    isSupportMode,
  } = useWorkspace();
  const [open, setOpen] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const [switchingId, setSwitchingId] = React.useState<string | null>(null);

  const query = search.trim().toLowerCase();
  const matchesQuery = React.useCallback(
    (w: Workspace) =>
      !query ||
      w.name.toLowerCase().includes(query) ||
      (w.industryOrSubtitle ?? "").toLowerCase().includes(query) ||
      w.kind.toLowerCase().includes(query),
    [query],
  );

  const consolidated = workspaces
    .filter((w) => w.kind === "consolidated")
    .filter(matchesQuery);
  const companies = workspaces
    .filter((w) => w.kind === "company")
    .filter(matchesQuery);
  const personal = workspaces
    .filter((w) => w.kind === "personal")
    .filter(matchesQuery);

  const ownIds = React.useMemo(
    () => new Set(workspaces.map((w) => w.id)),
    [workspaces],
  );
  const customerDirectoryWorkspaces = React.useMemo(
    () =>
      isPlatformSuperAdmin
        ? platformWorkspaces.filter(matchesQuery)
        : [],
    [isPlatformSuperAdmin, platformWorkspaces, matchesQuery],
  );

  const isPersonal = activeWorkspace.kind === "personal";
  const isConsolidated = activeWorkspace.kind === "consolidated";

  async function handleSelectCustomerWorkspace(ws: Workspace) {
    if (switchingId) return;
    setSwitchingId(ws.id);
    const res = await enterPlatformSupportWorkspaceAction({
      workspaceId: ws.id,
    });
    setSwitchingId(null);
    if (res.status === "success") {
      setOpen(false);
      setSearch("");
      router.push("/");
      router.refresh();
    }
  }

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch("");
      }}
    >
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex items-center justify-between gap-2 rounded-[10px] border px-2.5 py-1.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500/30 cursor-pointer",
            isSupportMode
              ? "border-violet-300 bg-violet-50 text-violet-950 hover:bg-violet-100/80"
              : isPersonal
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
                isSupportMode
                  ? "border-violet-200 bg-white"
                  : isPersonal
                    ? "border-[var(--net-border)] bg-[var(--surface)]"
                    : isConsolidated
                      ? "border-[var(--receivable-border)] bg-[var(--receivable-bg)]"
                      : "border-violet-200 bg-violet-50",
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
                  {isSupportMode
                    ? "Platform Support Context"
                    : isConsolidated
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

      <DropdownMenuContent
        align="start"
        className="w-[min(340px,calc(100vw-24px))] max-h-[75vh] overflow-y-auto"
      >
        {/* Search bar inside dropdown */}
        <div className="p-1.5 pb-1">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              placeholder="Search workspaces..."
              className="h-8 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] pl-8 pr-2.5 text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-violet-400 focus:bg-[var(--surface)] focus:outline-none"
            />
          </div>
        </div>

        {isPlatformSuperAdmin && (
          <>
            <DropdownMenuItem asChild className="mx-1 my-0.5 rounded-lg bg-violet-50 text-violet-800 focus:bg-violet-100">
              <Link
                href="/super-admin"
                onClick={() => setOpen(false)}
                className="flex items-center justify-between gap-2 font-semibold"
              >
                <span className="inline-flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-violet-600" />
                  Platform Control
                </span>
                <span className="rounded-md bg-violet-200/70 px-1.5 py-0.5 text-[10px] font-semibold text-violet-800">
                  Super Admin
                </span>
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}

        {consolidated.length > 0 && (
          <>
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
          </>
        )}

        <DropdownMenuSeparator />
        <DropdownMenuLabel className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5">
            <Building2 className="h-3 w-3" />
            My Companies ({companies.length})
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

        {personal.length > 0 && (
          <>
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
          </>
        )}

        {isPlatformSuperAdmin && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="flex items-center justify-between text-violet-700">
              <span>All Customer Workspaces ({customerDirectoryWorkspaces.length})</span>
            </DropdownMenuLabel>
            <DropdownMenuGroup>
              {customerDirectoryWorkspaces.length === 0 ? (
                <div className="px-2.5 py-2 text-xs text-[var(--muted-foreground)]">
                  No customer workspaces match.
                </div>
              ) : (
                customerDirectoryWorkspaces.map((ws) => (
                  <WorkspaceOption
                    key={`plat-${ws.id}`}
                    workspace={ws}
                    isSelected={ws.id === activeWorkspace.id}
                    showStatusBadge
                    badgeLabel={ownIds.has(ws.id) ? "Member" : undefined}
                    onSelect={() => void handleSelectCustomerWorkspace(ws)}
                  />
                ))
              )}
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function WorkspaceOption({
  workspace,
  isSelected,
  showStatusBadge = false,
  badgeLabel,
  onSelect,
}: {
  workspace: Workspace;
  isSelected: boolean;
  showStatusBadge?: boolean;
  badgeLabel?: string;
  onSelect: () => void;
}) {
  const isSuspended = workspace.status === "suspended";
  return (
    <DropdownMenuItem
      onSelect={onSelect}
      className={cn(
        "flex items-center justify-between gap-2 py-2 rounded-lg",
        isSelected && "bg-violet-50 text-violet-950",
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <div
          className={cn(
            "relative flex h-7 w-7 shrink-0 items-center justify-center rounded-md border",
            isSelected
              ? "border-violet-300 bg-white"
              : "border-[var(--border)] bg-[var(--surface-subtle)]",
          )}
        >
          <WorkspaceIcon workspace={workspace} />
          {showStatusBadge && (
            <span
              className={cn(
                "absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full ring-1 ring-white",
                isSuspended ? "bg-rose-500" : "bg-emerald-500",
              )}
            />
          )}
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-sm font-medium text-[var(--foreground)]">
              {workspace.name}
            </span>
            {badgeLabel && (
              <span className="rounded bg-slate-100 px-1 py-0.5 text-[9px] font-semibold text-slate-600">
                {badgeLabel}
              </span>
            )}
          </div>
          <div className="truncate text-[11px] text-[var(--muted-foreground)]">
            {showStatusBadge
              ? `${workspace.kind} · ${isSuspended ? "Suspended" : "Active"}${workspace.industryOrSubtitle ? ` · ${workspace.industryOrSubtitle}` : ""}`
              : workspace.industryOrSubtitle}
          </div>
        </div>
      </div>
      {isSelected && <Check className="h-4 w-4 shrink-0 text-violet-600" />}
    </DropdownMenuItem>
  );
}
