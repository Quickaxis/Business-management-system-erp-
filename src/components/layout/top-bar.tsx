"use client";

import Link from "next/link";
import {
  Bell,
  Building2,
  Command,
  Layers,
  Lock,
  LogOut,
  Plus,
  Search,
  Settings,
  User,
} from "lucide-react";
import { WorkspaceSwitcher } from "@/components/layout/workspace-switcher";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useWorkspace } from "@/context/workspace-context";
import { clearAllModuleCache } from "@/lib/cache/module-data-cache";
import { signOutAction } from "@/lib/auth/actions";

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "BO";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function TopBar() {
  const {
    user,
    workspaces,
    openQuickCapture,
    setIsSearchOpen,
    setActiveWorkspaceId,
    activeWorkspace,
  } = useWorkspace();

  const personalWorkspace = workspaces.find((w) => w.kind === "personal");
  const initials = getInitials(user.fullName);

  return (
    <header className="sticky top-0 z-30 flex h-[56px] md:h-[60px] items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-3.5 sm:px-5 lg:px-6">
      {/* Left: Mobile Brand + Workspace Switcher */}
      <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-2.5">
        <Link
          href="/"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--sidebar-bg)] text-[var(--sidebar-accent)] md:hidden"
          aria-label="Business OS Home"
        >
          <Command className="h-4 w-4" strokeWidth={2.1} />
        </Link>

        <div className="hidden sm:block">
          <WorkspaceSwitcher />
        </div>
        <div className="min-w-0 flex-1 sm:hidden">
          <WorkspaceSwitcher compact />
        </div>

        {activeWorkspace.kind === "personal" && (
          <Badge variant="info" className="hidden lg:inline-flex gap-1">
            <Lock className="h-3 w-3" />
            Personal · Isolated
          </Badge>
        )}
        {activeWorkspace.kind === "consolidated" && (
          <Badge variant="yellow" className="hidden lg:inline-flex gap-1">
            <Layers className="h-3 w-3" />
            Read-Only Consolidated
          </Badge>
        )}
        {activeWorkspace.kind === "company" && (
          <Badge variant="neutral" className="hidden xl:inline-flex gap-1.5">
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: activeWorkspace.accentHex }}
            />
            Active Company
          </Badge>
        )}
      </div>

      {/* Center/Right: Search + Quick Capture + Notifications + Profile */}
      <div className="flex items-center gap-2">
        {/* Global Search Trigger */}
        <button
          type="button"
          onClick={() => setIsSearchOpen(true)}
          className="hidden md:flex h-9 w-[220px] lg:w-[270px] items-center justify-between gap-2 rounded-[10px] border border-[var(--border)] bg-[var(--surface-subtle)] px-3 text-xs text-[var(--muted-foreground)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface)] cursor-pointer"
          aria-label="Open global search"
        >
          <span className="flex items-center gap-2 truncate">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
            <span className="truncate">Search people, money, leads...</span>
          </span>
          <kbd className="rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--muted-foreground)]">
            Ctrl K
          </kbd>
        </button>

        <Button
          variant="outline"
          size="icon-sm"
          className="md:hidden"
          onClick={() => setIsSearchOpen(true)}
          aria-label="Search"
        >
          <Search className="h-4 w-4 text-[var(--foreground)]" />
        </Button>

        {/* Quick Capture Desktop/Tablet CTA */}
        <Button
          size="sm"
          onClick={() => openQuickCapture("money_out")}
          className="hidden sm:inline-flex h-9 px-3.5"
        >
          <Plus className="h-4 w-4 text-[var(--sidebar-accent)]" />
          <span>Quick Capture</span>
        </Button>

        {/* Notifications Popover */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="icon-sm"
              className="relative h-9 w-9"
              aria-label="Notifications"
            >
              <Bell
                className="h-4 w-4 text-[var(--foreground)]"
                strokeWidth={1.75}
              />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-[290px]">
            <DropdownMenuLabel>Reminders & Alerts</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <div className="space-y-1.5 p-2 text-xs">
              <Link
                href="/leads"
                className="block rounded-lg p-2 hover:bg-[var(--surface-subtle)] text-[var(--foreground)]"
              >
                <div className="font-medium">Check today&apos;s follow-ups</div>
                <div className="text-[11px] text-[var(--muted-foreground)]">
                  Open Leads & Follow-ups →
                </div>
              </Link>
              <Link
                href="/tasks"
                className="block rounded-lg p-2 hover:bg-[var(--surface-subtle)] text-[var(--foreground)]"
              >
                <div className="font-medium">Review due tasks</div>
                <div className="text-[11px] text-[var(--muted-foreground)]">
                  Open Tasks →
                </div>
              </Link>
              <Link
                href="/money?tab=payables"
                className="block rounded-lg p-2 hover:bg-[var(--surface-subtle)] text-[var(--foreground)]"
              >
                <div className="font-medium">
                  Upcoming payables & receivables
                </div>
                <div className="text-[11px] text-[var(--muted-foreground)]">
                  Open Money →
                </div>
              </Link>
            </div>
          </DropdownMenuContent>
        </DropdownMenu>

        {/* Authenticated Owner Menu */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="flex h-9 items-center gap-2 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-left transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25231F]/25"
              aria-label="Account menu"
            >
              <span className="flex h-6 w-6 items-center justify-center rounded-md bg-[var(--sidebar-bg)] text-[11px] font-semibold text-[var(--sidebar-accent)]">
                {initials}
              </span>
              <span className="hidden lg:block max-w-[120px] truncate text-xs font-medium text-[var(--foreground)]">
                {user.fullName}
              </span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-[245px]">
            <DropdownMenuLabel>
              <div className="truncate text-xs font-semibold normal-case tracking-normal text-[var(--foreground)]">
                {user.fullName}
              </div>
              <div className="truncate text-[11px] font-normal normal-case tracking-normal text-[var(--muted-foreground)]">
                {user.email}
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {personalWorkspace && (
              <DropdownMenuItem
                onSelect={() => setActiveWorkspaceId(personalWorkspace.id)}
              >
                <User className="h-4 w-4 text-[var(--muted-foreground)]" />
                Switch to Personal
              </DropdownMenuItem>
            )}
            <DropdownMenuItem asChild>
              <Link href="/companies">
                <Building2 className="h-4 w-4 text-[var(--muted-foreground)]" />
                Companies
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link href="/settings">
                <Settings className="h-4 w-4 text-[var(--muted-foreground)]" />
                Settings
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <form action={signOutAction} onSubmit={() => clearAllModuleCache()}>
              <button
                type="submit"
                className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-[var(--money-out-text)] transition-colors hover:bg-[var(--money-out-bg)]"
              >
                <LogOut className="h-4 w-4" />
                Sign out
              </button>
            </form>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
