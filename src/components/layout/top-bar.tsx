"use client";

import * as React from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Bell,
  Building2,
  CheckCheck,
  LogOut,
  Plus,
  Search,
  Settings,
  ShieldCheck,
} from "lucide-react";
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
import {
  markAllNotificationsReadAction,
  markNotificationReadAction,
} from "@/lib/actions/business-actions";
import { signOutAction } from "@/lib/auth/actions";
import {
  clearAllModuleCache,
  invalidateModulesForDomain,
} from "@/lib/cache/module-data-cache";
import {
  NOTIFICATION_CATEGORY_LABELS,
} from "@/lib/notifications/notification-utils";
import { cn } from "@/lib/utils";
import type { NotificationRecord } from "@/types/workspace";

function formatCompactNotifTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "BO";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function TopBar() {
  const router = useRouter();
  const {
    user,
    scopedWorkspaceIds,
    openQuickCapture,
    setIsSearchOpen,
    isPlatformSuperAdmin,
  } = useWorkspace();

  const initials = getInitials(user.fullName);
  const scopeKey = scopedWorkspaceIds.join(",");

  const [unreadCount, setUnreadCount] = React.useState(0);
  const [recentNotifs, setRecentNotifs] = React.useState<NotificationRecord[]>([]);
  const [menuOpen, setMenuOpen] = React.useState(false);

  const loadNotificationsSummary = React.useCallback(
    async (withSync: boolean) => {
      if (!scopeKey) return;
      try {
        const res = await fetch(
          `/api/notifications?limit=6${withSync ? "&sync=1" : ""}`,
          { cache: "no-store" },
        );
        if (!res.ok) return;
        const json = (await res.json()) as {
          unreadCount?: number;
          notifications?: NotificationRecord[];
        };
        setUnreadCount(Number(json.unreadCount ?? 0));
        setRecentNotifs(json.notifications ?? []);
      } catch {
        // Keep header non-blocking on transient network issues
      }
    },
    [scopeKey],
  );

  React.useEffect(() => {
    if (!scopeKey) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      fetch(`/api/notifications?limit=6`, { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then(
          (
            json: {
              unreadCount?: number;
              notifications?: NotificationRecord[];
            } | null,
          ) => {
            if (!cancelled && json) {
              setUnreadCount(Number(json.unreadCount ?? 0));
              setRecentNotifs(json.notifications ?? []);
            }
          },
        )
        .catch(() => {
          // Ignore transient header polling errors
        });
    }, 1200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [scopeKey]);

  React.useEffect(() => {
    function handleRefresh() {
      void loadNotificationsSummary(false);
    }
    window.addEventListener("business-os:notifications-updated", handleRefresh);
    window.addEventListener("business-os:record-mutated", handleRefresh);
    return () => {
      window.removeEventListener(
        "business-os:notifications-updated",
        handleRefresh,
      );
      window.removeEventListener("business-os:record-mutated", handleRefresh);
    };
  }, [loadNotificationsSummary]);

  async function handleNotificationClick(item: NotificationRecord) {
    setMenuOpen(false);
    if (!item.isRead) {
      setUnreadCount((c) => Math.max(0, c - 1));
      setRecentNotifs((prev) =>
        prev.map((n) => (n.id === item.id ? { ...n, isRead: true } : n)),
      );
      await markNotificationReadAction({ notificationId: item.id, isRead: true });
      invalidateModulesForDomain("notification");
    }
    router.push(item.actionHref);
  }

  async function handleMarkAllRead() {
    setUnreadCount(0);
    setRecentNotifs((prev) => prev.map((n) => ({ ...n, isRead: true })));
    await markAllNotificationsReadAction({ workspaceIds: scopedWorkspaceIds });
    invalidateModulesForDomain("notification");
    window.dispatchEvent(new CustomEvent("business-os:notifications-updated"));
  }

  return (
    <div className="relative z-30 shrink-0 bg-[var(--surface)] pt-[env(safe-area-inset-top,0px)] md:pt-0">
      <header className="flex min-h-[56px] md:min-h-[60px] items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-3.5 sm:px-5 lg:px-6">
      {/* Left: Mobile Brand + Unified Title */}
      <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-2.5">
        <Link
          href="/"
          className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[#030116] ring-1 ring-black/10 md:hidden"
          aria-label="BizFlow Home"
        >
          <Image
            src="/brand/bizflow-icon.png"
            alt="BizFlow"
            width={32}
            height={32}
            className="h-8 w-8 object-cover"
          />
        </Link>

        <div className="min-w-0">
          <div className="truncate text-sm font-semibold leading-tight text-[var(--foreground)]">
            All Activity
          </div>
          <div className="hidden truncate text-[11px] text-[var(--muted-foreground)] sm:block">
            General and all accessible companies
          </div>
        </div>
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

        {/* Mobile Notifications Shortcut (navigates directly to /notifications) */}
        <Link
          href="/notifications"
          aria-label={
            unreadCount > 0
              ? `Notifications (${unreadCount} unread)`
              : "Notifications"
          }
          className="relative inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] transition-colors hover:bg-[var(--surface-subtle)] lg:hidden"
        >
          <Bell
            className="h-4 w-4 text-[var(--foreground)]"
            strokeWidth={1.75}
          />
          {unreadCount > 0 && (
            <span className="absolute -top-1 -right-1 flex min-w-[18px] h-[18px] items-center justify-center rounded-full bg-[var(--money-out-accent)] px-1 text-[10px] font-bold text-white shadow-xs">
              {unreadCount > 99 ? "99+" : unreadCount}
            </span>
          )}
        </Link>

        {/* Desktop Notifications Popover */}
        <div className="hidden lg:block">
          <DropdownMenu
            open={menuOpen}
            onOpenChange={(open) => {
              setMenuOpen(open);
              if (open) {
                void loadNotificationsSummary(true);
              }
            }}
          >
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="icon-sm"
                className="relative h-9 w-9"
                aria-label={
                  unreadCount > 0
                    ? `Notifications (${unreadCount} unread)`
                    : "Notifications"
                }
              >
                <Bell
                  className="h-4 w-4 text-[var(--foreground)]"
                  strokeWidth={1.75}
                />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 flex min-w-[18px] h-[18px] items-center justify-center rounded-full bg-[var(--money-out-accent)] px-1 text-[10px] font-bold text-white shadow-xs">
                    {unreadCount > 99 ? "99+" : unreadCount}
                  </span>
                )}
              </Button>
            </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-[330px] max-w-[92vw]">
            <div className="flex items-center justify-between px-2.5 py-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-[var(--foreground)]">
                  Notifications
                </span>
                {unreadCount > 0 && (
                  <Badge variant="negative" className="h-4 px-1.5 text-[10px]">
                    {unreadCount} unread
                  </Badge>
                )}
              </div>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => void handleMarkAllRead()}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--primary)] hover:underline cursor-pointer"
                >
                  <CheckCheck className="h-3 w-3" />
                  Mark all read
                </button>
              )}
            </div>
            <DropdownMenuSeparator />
            <div className="max-h-[320px] overflow-y-auto p-1.5 space-y-1">
              {recentNotifs.length === 0 ? (
                <div className="py-6 px-3 text-center text-xs text-[var(--muted-foreground)]">
                  No active alerts in this workspace scope.
                </div>
              ) : (
                recentNotifs.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => void handleNotificationClick(item)}
                    className={cn(
                      "w-full rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer",
                      item.isRead
                        ? "hover:bg-[var(--surface-subtle)] opacity-75"
                        : "bg-[var(--surface-subtle)]/80 hover:bg-[var(--surface-subtle)]",
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="flex items-center gap-1.5 min-w-0">
                        {!item.isRead && (
                          <span
                            className={cn(
                              "h-2 w-2 shrink-0 rounded-full",
                              item.severity === "critical"
                                ? "bg-[var(--money-out-accent)]"
                                : item.severity === "warning"
                                  ? "bg-[var(--pending-accent)]"
                                  : "bg-[var(--money-in-accent)]",
                            )}
                          />
                        )}
                        <span className="truncate text-xs font-semibold text-[var(--foreground)]">
                          {item.title}
                        </span>
                      </span>
                      <span className="shrink-0 text-[10px] text-[var(--muted-foreground)]">
                        {NOTIFICATION_CATEGORY_LABELS[item.category]}
                      </span>
                    </div>
                    {item.body && (
                      <div className="mt-0.5 truncate text-[11px] text-[var(--muted-foreground)]">
                        {item.body}
                      </div>
                    )}
                    <div className="mt-1 flex items-center justify-between text-[10px] text-[var(--muted-foreground)]">
                      <span>{item.workspaceName}</span>
                      <span>{formatCompactNotifTime(item.createdAt)}</span>
                    </div>
                  </button>
                ))
              )}
            </div>
            <DropdownMenuSeparator />
            <div className="flex items-center justify-between gap-2 p-1.5">
              <Link
                href="/notifications"
                onClick={() => setMenuOpen(false)}
                className="flex-1 rounded-lg px-2.5 py-1.5 text-center text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--surface-subtle)]"
              >
                Open Notification Center →
              </Link>
              <Link
                href="/notifications?tab=reminders&new=1"
                onClick={() => setMenuOpen(false)}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--surface-hover)]"
              >
                + Reminder
              </Link>
            </div>
          </DropdownMenuContent>
        </DropdownMenu>
        </div>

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
            {isPlatformSuperAdmin && (
              <DropdownMenuItem asChild>
                <Link href="/super-admin">
                  <ShieldCheck className="h-4 w-4 text-amber-600" />
                  Platform Control
                </Link>
              </DropdownMenuItem>
            )}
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
    </div>
  );
}
