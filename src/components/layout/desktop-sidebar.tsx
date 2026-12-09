"use client";

import * as React from "react";
import Image from "next/image";
import Link, { useLinkStatus } from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useWorkspace } from "@/context/workspace-context";
import {
  getModuleCacheKeyForHref,
  preloadModuleData,
} from "@/lib/cache/module-data-cache";
import {
  DESKTOP_BOTTOM_NAV,
  DESKTOP_NAV_GROUPS,
  formatAttentionBadgeCount,
  isNavHrefActive,
  type SidebarAttentionCounts,
} from "@/lib/navigation";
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

export function DesktopSidebar({
  attentionCounts = { pendingTasksCount: 0, attentionLeadsCount: 0 },
}: {
  attentionCounts?: SidebarAttentionCounts;
}) {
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

  function getBadgeLabelForItem(itemId: string): string | null {
    if (itemId === "tasks") {
      return formatAttentionBadgeCount(attentionCounts.pendingTasksCount);
    }
    if (itemId === "leads") {
      return formatAttentionBadgeCount(attentionCounts.attentionLeadsCount);
    }
    return null;
  }

  return (
    <aside
      aria-label="Primary navigation"
      className={cn(
        "hidden md:flex md:h-dvh md:flex-col md:shrink-0 md:border-r md:border-[var(--sidebar-border)] md:bg-[var(--sidebar-bg)] md:text-[var(--sidebar-fg)] md:transition-all md:duration-200",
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
          aria-label="BizFlow Home"
          className="flex min-w-0 items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sidebar-accent)]/50"
        >
          {isSidebarCollapsed ? (
            <Image
              src="/brand/bizflow-icon.png"
              alt="BizFlow"
              width={32}
              height={32}
              className="h-8 w-8 shrink-0 rounded-lg object-cover shadow-xs ring-1 ring-white/10"
              priority
            />
          ) : (
            <div className="flex min-w-0 items-center overflow-hidden rounded-lg bg-[#030116]">
              <Image
                src="/brand/bizflow-wordmark.png"
                alt="BizFlow"
                width={126}
                height={42}
                className="h-9 w-auto object-contain"
                priority
              />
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

      {/* Grouped module navigation */}
      <nav
        aria-label="Primary navigation"
        className="flex-1 overflow-y-auto px-2.5 py-3"
      >
        {DESKTOP_NAV_GROUPS.map((group, groupIdx) => (
          <div
            key={group.id}
            className={cn(
              groupIdx > 0 &&
                "mt-2.5 border-t border-[var(--sidebar-border)]/80 pt-2.5",
            )}
          >
            {!isSidebarCollapsed && (
              <div className="mb-1 px-3 text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--sidebar-muted)]/75">
                {group.label}
              </div>
            )}
            <div className="space-y-1">
              {group.items.map((item) => {
                const isActive = isNavHrefActive(pathname, item.href);
                const Icon = item.icon;
                const badgeText = getBadgeLabelForItem(item.id);
                const accessibleTitle = isSidebarCollapsed
                  ? badgeText
                    ? `${item.label} (${badgeText})`
                    : item.label
                  : undefined;

                return (
                  <Link
                    key={item.id}
                    href={item.href}
                    aria-current={isActive ? "page" : undefined}
                    onMouseEnter={() => scheduleHoverPreload(item.href)}
                    onFocus={() => scheduleHoverPreload(item.href)}
                    title={accessibleTitle}
                    className={cn(
                      "group relative flex items-center gap-2.5 rounded-[10px] px-3 py-2 text-[13.5px] font-medium transition-all",
                      isActive
                        ? "bg-[var(--sidebar-active)] font-semibold text-white ring-1 ring-[var(--sidebar-accent)]/40"
                        : "text-[var(--sidebar-muted)] hover:bg-[var(--sidebar-hover)] hover:text-[var(--sidebar-fg)]",
                      isSidebarCollapsed && "justify-center px-0",
                    )}
                  >
                    {isActive && (
                      <span
                        aria-hidden="true"
                        className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-gradient-to-b from-[#38bdf8] via-[#4f46e5] to-[#7c3aed]"
                      />
                    )}
                    <span className="relative inline-flex shrink-0 items-center justify-center">
                      <Icon
                        className={cn(
                          "h-4 w-4 shrink-0 transition-colors",
                          isActive
                            ? "text-[#818cf8]"
                            : "text-[var(--sidebar-muted)] group-hover:text-[var(--sidebar-fg)]",
                        )}
                        strokeWidth={isActive ? 2.1 : 1.85}
                      />
                      {isSidebarCollapsed && badgeText && (
                        <span
                          aria-label={`${badgeText} needing attention`}
                          className="absolute -top-2 -right-2.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#4f46e5] px-1 text-[9px] font-bold leading-none text-white tabular-nums ring-2 ring-[var(--sidebar-bg)]"
                        >
                          {badgeText}
                        </span>
                      )}
                    </span>
                    {!isSidebarCollapsed && (
                      <>
                        <span className="truncate">{item.label}</span>
                        {badgeText && (
                          <span
                            aria-label={`${badgeText} needing attention`}
                            className={cn(
                              "ml-auto inline-flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full px-1.5 text-[10.5px] font-semibold tabular-nums",
                              isActive
                                ? "bg-[#4f46e5] text-white ring-1 ring-[#818cf8]/50"
                                : "bg-white/12 text-[#c7d2fe]",
                            )}
                          >
                            {badgeText}
                          </span>
                        )}
                        <NavPendingDot />
                      </>
                    )}
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Bottom utility navigation */}
      <div className="border-t border-[var(--sidebar-border)] px-2.5 py-3 space-y-1">
        {DESKTOP_BOTTOM_NAV.map((item) => {
          const isActive = isNavHrefActive(pathname, item.href);
          const Icon = item.icon;

          return (
            <Link
              key={item.id}
              href={item.href}
              aria-current={isActive ? "page" : undefined}
              onMouseEnter={() => scheduleHoverPreload(item.href)}
              onFocus={() => scheduleHoverPreload(item.href)}
              title={isSidebarCollapsed ? item.label : undefined}
              className={cn(
                "group relative flex items-center gap-2.5 rounded-[10px] px-3 py-2 text-[13.5px] font-medium transition-all",
                isActive
                  ? "bg-[var(--sidebar-active)] font-semibold text-white ring-1 ring-[var(--sidebar-accent)]/40"
                  : "text-[var(--sidebar-muted)] hover:bg-[var(--sidebar-hover)] hover:text-[var(--sidebar-fg)]",
                isSidebarCollapsed && "justify-center px-0",
              )}
            >
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-gradient-to-b from-[#38bdf8] via-[#4f46e5] to-[#7c3aed]"
                />
              )}
              <Icon
                className={cn(
                  "h-4 w-4 shrink-0",
                  isActive
                    ? "text-[#818cf8]"
                    : "text-[var(--sidebar-muted)] group-hover:text-[var(--sidebar-fg)]",
                )}
                strokeWidth={isActive ? 2.1 : 1.85}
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
