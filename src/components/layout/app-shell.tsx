"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { DesktopSidebar } from "@/components/layout/desktop-sidebar";
import { MobileBottomNav } from "@/components/layout/mobile-bottom-nav";
import { TopBar } from "@/components/layout/top-bar";
import { TopNavProgress } from "@/components/layout/top-nav-progress";
import { useWorkspace } from "@/context/workspace-context";
import { preloadModuleData } from "@/lib/cache/module-data-cache";
import { DESKTOP_PRIMARY_NAV } from "@/lib/navigation";

const QuickCaptureDialog = dynamic(
  () =>
    import("@/components/quick-capture/quick-capture-dialog").then(
      (mod) => mod.QuickCaptureDialog,
    ),
  { ssr: false },
);

const CommandSearchDialog = dynamic(
  () =>
    import("@/components/search/command-search-dialog").then(
      (mod) => mod.CommandSearchDialog,
    ),
  { ssr: false },
);

export function AppShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const {
    user,
    activeWorkspace,
    scopedWorkspaceIds,
    isQuickCaptureOpen,
    isSearchOpen,
  } = useWorkspace();

  const scopeIdsKey = scopedWorkspaceIds.join(",");
  const prefetchedRef = React.useRef(false);
  const preloadedScopeRef = React.useRef<string>("");

  // Intelligent idle route preloading: prefetch route JS/shells once per session,
  // then politely warm top 2 frequent modules (People, Money) once per scope.
  React.useEffect(() => {
    let cancelled = false;
    const ids = scopeIdsKey ? scopeIdsKey.split(",") : [];
    const warmKey = `${user.id}|${activeWorkspace.id}|${scopeIdsKey}`;

    const scheduleIdle = (cb: () => void, timeoutMs: number): (() => void) => {
      if (typeof window !== "undefined" && "requestIdleCallback" in window) {
        const win = window as Window & {
          requestIdleCallback: (
            fn: () => void,
            opts?: { timeout: number },
          ) => number;
          cancelIdleCallback: (id: number) => void;
        };
        const id = win.requestIdleCallback(cb, { timeout: timeoutMs });
        return () => win.cancelIdleCallback(id);
      }
      const id = setTimeout(cb, Math.min(timeoutMs, 1200));
      return () => clearTimeout(id);
    };

    const cancelPrefetch = prefetchedRef.current
      ? () => {}
      : scheduleIdle(() => {
          if (cancelled || prefetchedRef.current) return;
          prefetchedRef.current = true;
          for (const item of DESKTOP_PRIMARY_NAV) {
            if (item.href !== pathname) {
              router.prefetch(item.href);
            }
          }
          router.prefetch("/settings");
        }, 1200);

    const warmTimer =
      preloadedScopeRef.current === warmKey
        ? null
        : setTimeout(async () => {
            if (cancelled || preloadedScopeRef.current === warmKey) return;
            preloadedScopeRef.current = warmKey;
            const priorityModules = ["people", "money"] as const;
            for (const mod of priorityModules) {
              if (cancelled) break;
              const modHref = mod === "people" ? "/people" : "/money";
              if (pathname === modHref) continue;
              await preloadModuleData({
                userId: user.id,
                activeWorkspaceId: activeWorkspace.id,
                scopedWorkspaceIds: ids,
                moduleKey: mod,
              });
            }
          }, 1800);

    return () => {
      cancelled = true;
      cancelPrefetch();
      if (warmTimer) clearTimeout(warmTimer);
    };
  }, [user.id, activeWorkspace.id, scopeIdsKey, pathname, router]);

  return (
    <div className="flex min-h-dvh w-full bg-[var(--background)] text-[var(--foreground)]">
      <TopNavProgress />
      <DesktopSidebar />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />

        <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 pt-5 pb-24 sm:px-6 md:pb-10">
          {children}
        </main>
      </div>

      <MobileBottomNav />
      {isQuickCaptureOpen && <QuickCaptureDialog />}
      {isSearchOpen && <CommandSearchDialog />}
    </div>
  );
}

