"use client";

import * as React from "react";
import Image from "next/image";
import Link, { useLinkStatus } from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Home, IndianRupee, Menu, Plus, Users, X } from "lucide-react";
import { useWorkspace } from "@/context/workspace-context";
import {
  getModuleCacheKeyForHref,
  preloadModuleData,
} from "@/lib/cache/module-data-cache";
import {
  formatAttentionBadgeCount,
  isNavHrefActive,
  MOBILE_MORE_NAV_GROUPS,
  type SidebarAttentionCounts,
} from "@/lib/navigation";
import { cn } from "@/lib/utils";

export function MobileBottomNav({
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
    openQuickCapture,
    isMoreOpen,
    setIsMoreOpen,
  } = useWorkspace();

  const warmHref = React.useCallback(
    (href: string) => {
      router.prefetch(href);
      const mod = getModuleCacheKeyForHref(href);
      if (!mod) return;
      void preloadModuleData({
        userId: user.id,
        activeWorkspaceId: activeWorkspace.id,
        scopedWorkspaceIds,
        moduleKey: mod,
      });
    },
    [router, user.id, activeWorkspace.id, scopedWorkspaceIds],
  );

  // Prevent background page scroll and allow Escape key dismissal while More drawer is open
  React.useEffect(() => {
    if (!isMoreOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsMoreOpen(false);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isMoreOpen, setIsMoreOpen]);

  return (
    <>
      {/* More Modules Sheet / Drawer */}
      {isMoreOpen && (
        <div
          className="fixed inset-0 z-50 md:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="More modules"
        >
          <div
            className="fixed inset-0 bg-[#191A17]/55"
            onClick={() => setIsMoreOpen(false)}
          />
          <div className="fixed inset-x-0 bottom-0 z-50 flex max-h-[82dvh] flex-col rounded-t-2xl border-t border-[var(--border)] bg-[var(--surface)] shadow-2xl">
            <div className="shrink-0 px-4 pt-3 pb-3 border-b border-[var(--border)]">
              <div className="mx-auto mb-2.5 h-1 w-10 rounded-full bg-[var(--border-strong)]" />
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <Image
                    src="/brand/bizflow-icon.png"
                    alt="BizFlow"
                    width={32}
                    height={32}
                    className="h-8 w-8 rounded-lg object-cover ring-1 ring-black/10"
                  />
                  <div>
                    <h2 className="text-sm font-semibold text-[var(--foreground)]">
                      BizFlow Modules
                    </h2>
                    <p className="text-[11px] text-[var(--muted-foreground)]">
                      Navigate workspaces and operations
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsMoreOpen(false)}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--foreground)] hover:bg-[var(--surface-hover)] cursor-pointer"
                  aria-label="Close modules menu"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="space-y-4 overflow-y-auto px-4 pt-3.5 pb-[calc(env(safe-area-inset-bottom)+20px)]">
              {MOBILE_MORE_NAV_GROUPS.map((group) => (
                <div key={group.id} className="space-y-2">
                  <div className="px-0.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--muted-foreground)]">
                    {group.label}
                  </div>
                  <div className="grid grid-cols-2 min-[360px]:grid-cols-3 gap-2.5">
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      const isActive = isNavHrefActive(pathname, item.href);
                      const badgeText =
                        item.id === "tasks"
                          ? formatAttentionBadgeCount(
                              attentionCounts.pendingTasksCount,
                            )
                          : item.id === "leads"
                            ? formatAttentionBadgeCount(
                                attentionCounts.attentionLeadsCount,
                              )
                            : null;

                      return (
                        <Link
                          key={item.id}
                          href={item.href}
                          aria-current={isActive ? "page" : undefined}
                          onTouchStart={() => warmHref(item.href)}
                          onMouseEnter={() => warmHref(item.href)}
                          onClick={() => setIsMoreOpen(false)}
                          className={cn(
                            "relative flex min-h-[80px] flex-col items-center justify-center gap-1.5 rounded-xl border px-2 py-3 text-center transition-colors",
                            isActive
                              ? "border-[var(--primary)] bg-[var(--primary)]/10 text-[var(--foreground)] ring-1 ring-[var(--primary)]/30"
                              : "border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] active:bg-[var(--surface-subtle)]",
                          )}
                        >
                          {badgeText && (
                            <span className="absolute top-1.5 right-1.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[var(--primary)] px-1 text-[10px] font-semibold leading-none text-white tabular-nums">
                              {badgeText}
                            </span>
                          )}
                          <Icon
                            className={cn(
                              "h-5 w-5 shrink-0",
                              isActive && "text-[var(--primary)]",
                            )}
                            strokeWidth={isActive ? 2 : 1.75}
                          />
                          <span className="truncate max-w-full text-xs font-medium leading-tight">
                            {item.label}
                          </span>
                        </Link>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Dark Charcoal Fixed Bottom Navigation Bar (hidden while drawer is open to avoid overlap) */}
      {!isMoreOpen && (
        <nav
          aria-label="Mobile navigation"
          className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--sidebar-border)] bg-[var(--sidebar-bg)] text-[var(--sidebar-fg)] md:hidden pb-[env(safe-area-inset-bottom)]"
        >
          <div className="grid h-16 grid-cols-5 items-center px-1">
            <MobileTabLink
              href="/"
              label="Home"
              icon={<Home className="h-5 w-5" strokeWidth={1.75} />}
              isActive={pathname === "/"}
              onWarm={warmHref}
            />

            <MobileTabLink
              href="/people"
              label="People"
              icon={<Users className="h-5 w-5" strokeWidth={1.75} />}
              isActive={isNavHrefActive(pathname, "/people")}
              onWarm={warmHref}
            />

            {/* Central Prominent BizFlow Quick Add Button */}
            <div className="flex flex-col items-center justify-center">
              <button
                type="button"
                onClick={() => openQuickCapture("money_out")}
                className="-mt-4 flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-[#38bdf8] via-[#4f46e5] to-[#7c3aed] text-white shadow-[0_6px_16px_rgba(79,70,229,0.45)] ring-4 ring-[var(--sidebar-bg)] transition-transform active:scale-95 cursor-pointer"
                aria-label="Quick Add"
              >
                <Plus className="h-5 w-5" strokeWidth={2.3} />
              </button>
              <span className="mt-0.5 text-[10px] font-semibold text-[var(--sidebar-fg)]">
                Quick Add
              </span>
            </div>

            <MobileTabLink
              href="/money"
              label="Money"
              icon={<IndianRupee className="h-5 w-5" strokeWidth={1.75} />}
              isActive={isNavHrefActive(pathname, "/money")}
              onWarm={warmHref}
            />

            <button
              type="button"
              onClick={() => setIsMoreOpen(true)}
              className="relative flex flex-col items-center justify-center gap-1 py-1 text-[11px] font-medium text-[var(--sidebar-muted)] transition-colors hover:text-[var(--sidebar-fg)] cursor-pointer"
            >
              <span className="relative inline-flex">
                <Menu className="h-5 w-5" strokeWidth={1.75} />
                {formatAttentionBadgeCount(
                  attentionCounts.pendingTasksCount +
                    attentionCounts.attentionLeadsCount,
                ) && (
                  <span className="absolute -top-1.5 -right-2 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#4f46e5] px-1 text-[9px] font-bold leading-none text-white tabular-nums ring-2 ring-[var(--sidebar-bg)]">
                    {formatAttentionBadgeCount(
                      attentionCounts.pendingTasksCount +
                        attentionCounts.attentionLeadsCount,
                    )}
                  </span>
                )}
              </span>
              <span>More</span>
            </button>
          </div>
        </nav>
      )}
    </>
  );
}

function MobileTabPendingContent({
  label,
  icon,
}: {
  label: string;
  icon: React.ReactNode;
}) {
  const { pending } = useLinkStatus();
  return (
    <>
      <span className={cn(pending && "animate-pulse opacity-75")}>{icon}</span>
      <span>{label}</span>
    </>
  );
}

function MobileTabLink({
  href,
  label,
  icon,
  isActive,
  onWarm,
}: {
  href: string;
  label: string;
  icon: React.ReactNode;
  isActive: boolean;
  onWarm: (href: string) => void;
}) {
  return (
    <Link
      href={href}
      onTouchStart={() => onWarm(href)}
      onMouseEnter={() => onWarm(href)}
      className={cn(
        "flex flex-col items-center justify-center gap-1 py-1 text-[11px] font-medium transition-colors",
        isActive
          ? "text-[var(--sidebar-accent)]"
          : "text-[var(--sidebar-muted)]",
      )}
    >
      <MobileTabPendingContent label={label} icon={icon} />
    </Link>
  );
}
