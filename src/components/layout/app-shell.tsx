"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ArrowLeft, Mail, ShieldCheck } from "lucide-react";
import { DesktopSidebar } from "@/components/layout/desktop-sidebar";
import { MobileBottomNav } from "@/components/layout/mobile-bottom-nav";
import { TopBar } from "@/components/layout/top-bar";
import { TopNavProgress } from "@/components/layout/top-nav-progress";
import { useWorkspace } from "@/context/workspace-context";
import { exitPlatformSupportWorkspaceAction } from "@/lib/actions/super-admin-actions";
import { preloadModuleData } from "@/lib/cache/module-data-cache";
import {
  DESKTOP_PRIMARY_NAV,
  type SidebarAttentionCounts,
} from "@/lib/navigation";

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

const CapacitorNativeBridge = dynamic(
  () =>
    import("@/components/mobile/capacitor-bridge").then(
      (mod) => mod.CapacitorNativeBridge,
    ),
  { ssr: false },
);

export function AppShell({
  children,
  pendingInvitationsCount = 0,
  initialAttentionCounts = { pendingTasksCount: 0, attentionLeadsCount: 0 },
}: {
  children: React.ReactNode;
  pendingInvitationsCount?: number;
  initialAttentionCounts?: SidebarAttentionCounts;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const {
    user,
    workspaces,
    activeWorkspace,
    scopedWorkspaceIds,
    isQuickCaptureOpen,
    isSearchOpen,
    isPlatformSuperAdmin,
    isSupportMode,
    supportModeReadOnly,
  } = useWorkspace();
  const [exitingSupport, setExitingSupport] = React.useState(false);
  const [exitSupportError, setExitSupportError] = React.useState<string | null>(null);
  const [clientCounts, setClientCounts] = React.useState<{
    scopeKey: string;
    counts: SidebarAttentionCounts;
  } | null>(null);

  async function handleBackToPlatformControl() {
    if (exitingSupport) return;
    setExitingSupport(true);
    setExitSupportError(null);
    try {
      const res = await exitPlatformSupportWorkspaceAction();
      if (res.status !== "success") {
        setExitSupportError(
          res.message ?? "Unable to end support session. Please try again.",
        );
        return;
      }
      router.push("/super-admin?tab=workspaces");
      router.refresh();
    } catch {
      setExitSupportError("Unable to end support session. Please try again.");
    } finally {
      setExitingSupport(false);
    }
  }

  const scopeIdsKey = scopedWorkspaceIds.join(",");
  const attentionCounts =
    clientCounts && clientCounts.scopeKey === scopeIdsKey
      ? clientCounts.counts
      : initialAttentionCounts;
  const prefetchedRef = React.useRef(false);
  const preloadedScopeRef = React.useRef<string>("");
  const lastFetchedScopeRef = React.useRef<string>(scopeIdsKey);
  const scrollContainerRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [pathname]);

  const refreshAttentionCounts = React.useCallback(async () => {
    try {
      const res = await fetch("/api/workspace/attention-counts", {
        cache: "no-store",
      });
      if (!res.ok) return;
      const json = (await res.json()) as Partial<SidebarAttentionCounts>;
      setClientCounts({
        scopeKey: scopeIdsKey,
        counts: {
          pendingTasksCount: Number(json.pendingTasksCount ?? 0),
          attentionLeadsCount: Number(json.attentionLeadsCount ?? 0),
        },
      });
    } catch {
      // Ignore transient network errors
    }
  }, [scopeIdsKey]);

  React.useEffect(() => {
    if (lastFetchedScopeRef.current !== scopeIdsKey) {
      lastFetchedScopeRef.current = scopeIdsKey;
      void refreshAttentionCounts();
    }
  }, [scopeIdsKey, refreshAttentionCounts]);

  React.useEffect(() => {
    const onMutated = (ev: Event) => {
      const detail = (ev as CustomEvent<{ type?: string }>).detail;
      if (detail?.type === "task" || detail?.type === "lead") {
        void refreshAttentionCounts();
      }
    };
    window.addEventListener("business-os:record-mutated", onMutated);
    return () => {
      window.removeEventListener("business-os:record-mutated", onMutated);
    };
  }, [refreshAttentionCounts]);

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
    <div className="flex h-dvh w-full overflow-hidden bg-[var(--background)] text-[var(--foreground)]">
      <TopNavProgress />
      <DesktopSidebar attentionCounts={attentionCounts} />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {isPlatformSuperAdmin && isSupportMode && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-violet-200 bg-violet-50 px-4 py-2 text-xs text-violet-950 sm:px-6">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-violet-600 px-2.5 py-0.5 text-[11px] font-semibold text-white">
                <ShieldCheck className="h-3.5 w-3.5" />
                {supportModeReadOnly
                  ? "Platform Support Context"
                  : "FULL ADMIN ACCESS"}
              </span>
              <span className="font-semibold truncate">
                {activeWorkspace.name}
              </span>
              <span className="text-[11px] text-violet-700 truncate">
                · Admin: {user.fullName} ({user.email})
              </span>
              {supportModeReadOnly && (
                <span className="rounded-md border border-violet-200 bg-white px-2 py-0.5 text-[11px] font-medium text-violet-700">
                  Read-only fallback
                </span>
              )}
            </div>
            <button
              type="button"
              disabled={exitingSupport}
              onClick={() => void handleBackToPlatformControl()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-violet-300 bg-white px-3 py-1 text-xs font-semibold text-violet-800 shadow-xs transition-colors hover:bg-violet-100 disabled:opacity-60"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {exitingSupport ? "Returning..." : "Back to Platform Control"}
            </button>
            {exitSupportError && (
              <p role="alert" className="w-full text-xs font-medium text-rose-700">
                {exitSupportError}
              </p>
            )}
          </div>
        )}
        <TopBar />

        {pendingInvitationsCount > 0 && pathname !== "/invitations" && (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-950 sm:px-6">
            <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-2 font-medium">
                <Mail className="h-3.5 w-3.5 text-amber-700" />
                You have {pendingInvitationsCount} pending workspace{" "}
                {pendingInvitationsCount === 1 ? "invitation" : "invitations"}.
              </span>
              <Link
                href="/invitations"
                className="font-semibold text-amber-900 underline hover:text-amber-700"
              >
                Review &amp; Accept Invitations
              </Link>
            </div>
          </div>
        )}

        <div
          ref={scrollContainerRef}
          data-app-scroll-container="true"
          className="min-w-0 min-h-0 flex-1 overflow-y-auto overscroll-y-contain touch-pan-y"
        >
          <main className="app-main-content mx-auto w-full min-w-0 max-w-[1440px] overflow-x-clip px-3.5 pt-5 sm:px-6">
            {children}
          </main>
        </div>
      </div>

      <MobileBottomNav attentionCounts={attentionCounts} />
      <CapacitorNativeBridge
        userId={user.id}
        userEmail={user.email}
        activeWorkspaceId={activeWorkspace.id}
        workspaces={workspaces}
      />
      {isQuickCaptureOpen && <QuickCaptureDialog />}
      {isSearchOpen && <CommandSearchDialog />}
    </div>
  );
}

