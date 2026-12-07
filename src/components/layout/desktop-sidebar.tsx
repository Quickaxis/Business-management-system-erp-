"use client";

import * as React from "react";
import Link, { useLinkStatus } from "next/link";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { Command, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useWorkspace } from "@/context/workspace-context";
import {
  getModuleCacheKeyForHref,
  preloadModuleData,
} from "@/lib/cache/module-data-cache";
import { DESKTOP_BOTTOM_NAV, DESKTOP_PRIMARY_NAV } from "@/lib/navigation";
import { cn } from "@/lib/utils";

function NavPendingDot() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return (
    <span
      aria-hidden="true"
      className="ml-auto h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--sidebar-accent)]"
    />
  );
}

export function DesktopSidebar() {
  const router = useRouter();
  const pathname = usePathname();
  const {
    user,
    activeWorkspace,
    scopedWorkspaceIds,
    isSidebarCollapsed,
    setIsSidebarCollapsed,
  } = useWorkspace();
  const hoverTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleHoverPreload = React.useCallback(
    (href: string) => {
      router.prefetch(href);
      const mod = getModuleCacheKeyForHref(href);
      if (!mod) return;
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = setTimeout(() => {
        void preloadModuleData({
          userId: user.id,
          activeWorkspaceId: activeWorkspace.id,
          scopedWorkspaceIds,
          moduleKey: mod,
        });
      }, 80);
    },
    [router, user.id, activeWorkspace.id, scopedWorkspaceIds],
  );

  React.useEffect(() => {
    return () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    };
  }, []);

  return (
    <aside
      aria-label="Primary navigation"
      className={cn(
        "hidden md:flex md:flex-col md:shrink-0 md:border-r md:border-[var(--sidebar-border)] md:bg-[var(--sidebar-bg)] md:text-[var(--sidebar-fg)] md:transition-all md:duration-200",
        isSidebarCollapsed ? "md:w-[68px]" : "md:w-[240px]",
      )}
    >
      {/* Brand header */}
      <div
        className={cn(
          "flex h-[60px] items-center border-b border-[var(--sidebar-border)] px-3.5",
          isSidebarCollapsed ? "justify-center" : "justify-between",
        )}
      >
        <Link
          href="/"
          className="flex min-w-0 items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-accent)]/50"
        >
          <div className="relative h-8 w-8 shrink-0 overflow-hidden rounded-[10px] shadow-[0_0_18px_rgba(124,58,237,0.22)]">
            <Image src="/icons/icon.svg" alt="BizFlow" fill sizes="32px" className="object-cover" priority />
          </div>
          {!isSidebarCollapsed && (
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold tracking-tight text-[var(--sidebar-fg)]">
                BizFlow
              </div>
              <div className="truncate text-[11px] text-[var(--sidebar-muted)]">
                Business workspace
              </div>
            </div>
          )}
        </Link>

        {!isSidebarCollapsed && (
          <button
            type="button"
            onClick={() => setIsSidebarCollapsed(true)}
            className="rounded-md p-1.5 text-[var(--sidebar-muted)] transition-colors hover:bg-[var(--sidebar-hover)] hover:text-[var(--sidebar-fg)] cursor-pointer"
            aria-label="Collapse sidebar"
            title="Collapse sidebar"
          >
            <PanelLeftClose className="h-4 w-4" strokeWidth={1.75} />
          </button>
        )}
      </div>

      {/* Expand trigger when collapsed */}
      {isSidebarCollapsed && (
        <div className="flex justify-center pt-3">
          <button
            type="button"
            onClick={() => setIsSidebarCollapsed(false)}
            className="rounded-md p-2 text-[var(--sidebar-muted)] transition-colors hover:bg-[var(--sidebar-hover)] hover:text-[var(--sidebar-fg)] cursor-pointer"
            aria-label="Expand sidebar"
            title="Expand sidebar"
          >
            <PanelLeftOpen className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>
      )}

      {/* Primary module navigation */}
      <nav className="flex-1 space-y-1 overflow-y-auto px-2.5 py-3.5">
        {DESKTOP_PRIMARY_NAV.map((item) => {
          const isActive =
            item.href === "/"
              ? pathname === "/"
              : pathname.startsWith(item.href);
          const Icon = item.icon;

          return (
            <Link
              key={item.id}
              href={item.href}
              onMouseEnter={() => scheduleHoverPreload(item.href)}
              onFocus={() => scheduleHoverPreload(item.href)}
              title={isSidebarCollapsed ? item.label : undefined}
              className={cn(
                "group relative flex items-center gap-2.5 rounded-[10px] px-3 py-2 text-[13.5px] font-medium transition-colors",
                isActive
                  ? "bg-[var(--sidebar-active)] text-[var(--sidebar-fg)] shadow-[inset_3px_0_0_var(--sidebar-accent)]"
                  : "text-[var(--sidebar-muted)] hover:bg-[var(--sidebar-hover)] hover:text-[var(--sidebar-fg)]",
                isSidebarCollapsed && "justify-center px-0 shadow-none",
              )}
            >
              <Icon
                className={cn(
                  "h-4 w-4 shrink-0 transition-colors",
                  isActive
                    ? "text-[var(--sidebar-accent)]"
                    : "text-[var(--sidebar-muted)] group-hover:text-[var(--sidebar-fg)]",
                )}
                strokeWidth={1.85}
              />
              {!isSidebarCollapsed && (
                <>
                  <span className="truncate">{item.label}</span>
                  <NavPendingDot />
                </>
              )}
            </Link>
          );
        })}
      </nav>

      {/* Bottom utility navigation */}
      <div className="border-t border-[var(--sidebar-border)] px-2.5 py-3 space-y-1">
        {DESKTOP_BOTTOM_NAV.map((item) => {
          const isActive = pathname.startsWith(item.href);
          const Icon = item.icon;

          return (
            <Link
              key={item.id}
              href={item.href}
              onMouseEnter={() => scheduleHoverPreload(item.href)}
              onFocus={() => scheduleHoverPreload(item.href)}
              title={isSidebarCollapsed ? item.label : undefined}
              className={cn(
                "group flex items-center gap-2.5 rounded-[10px] px-3 py-2 text-[13.5px] font-medium transition-colors",
                isActive
                  ? "bg-[var(--sidebar-active)] text-[var(--sidebar-fg)] shadow-[inset_3px_0_0_var(--sidebar-accent)]"
                  : "text-[var(--sidebar-muted)] hover:bg-[var(--sidebar-hover)] hover:text-[var(--sidebar-fg)]",
                isSidebarCollapsed && "justify-center px-0 shadow-none",
              )}
            >
              <Icon
                className={cn(
                  "h-4 w-4 shrink-0",
                  isActive
                    ? "text-[var(--sidebar-accent)]"
                    : "text-[var(--sidebar-muted)] group-hover:text-[var(--sidebar-fg)]",
                )}
                strokeWidth={1.85}
              />
              {!isSidebarCollapsed && (
                <>
                  <span className="truncate">{item.label}</span>
                  <NavPendingDot />
                </>
              )}
            </Link>
          );
        })}
      </div>
    </aside>
  );
}
