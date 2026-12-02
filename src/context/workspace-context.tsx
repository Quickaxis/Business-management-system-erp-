"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  invalidateModulesForDomain,
  syncModuleCacheOwner,
  type MutationDomain,
} from "@/lib/cache/module-data-cache";
import type {
  AuthenticatedUser,
  QuickCaptureRecordType,
  Workspace,
} from "@/types/workspace";

interface WorkspaceContextValue {
  user: AuthenticatedUser;
  workspaces: Workspace[];
  platformWorkspaces: Workspace[];
  activeWorkspace: Workspace;
  scopedWorkspaceIds: string[];
  r2Configured: boolean;
  isPlatformSuperAdmin: boolean;
  isSupportMode: boolean;
  supportModeReadOnly: boolean;
  setActiveWorkspaceId: (id: string) => void;
  isSidebarCollapsed: boolean;
  setIsSidebarCollapsed: React.Dispatch<React.SetStateAction<boolean>>;
  isQuickCaptureOpen: boolean;
  openQuickCapture: (defaultType?: QuickCaptureRecordType) => void;
  closeQuickCapture: () => void;
  quickCaptureType: QuickCaptureRecordType;
  setQuickCaptureType: (type: QuickCaptureRecordType) => void;
  isSearchOpen: boolean;
  setIsSearchOpen: React.Dispatch<React.SetStateAction<boolean>>;
  isMoreOpen: boolean;
  setIsMoreOpen: React.Dispatch<React.SetStateAction<boolean>>;
}

const WorkspaceContext = React.createContext<WorkspaceContextValue | null>(
  null,
);

const WORKSPACE_COOKIE = "business_os_workspace";

export function WorkspaceProvider({
  initialUser,
  initialWorkspaces,
  initialPlatformWorkspaces = [],
  initialActiveWorkspaceId,
  r2Configured = false,
  isPlatformSuperAdmin = false,
  isSupportMode = false,
  supportModeReadOnly = false,
  children,
}: {
  initialUser: AuthenticatedUser;
  initialWorkspaces: Workspace[];
  initialPlatformWorkspaces?: Workspace[];
  initialActiveWorkspaceId: string;
  r2Configured?: boolean;
  isPlatformSuperAdmin?: boolean;
  isSupportMode?: boolean;
  supportModeReadOnly?: boolean;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [pendingWorkspace, setPendingWorkspace] = React.useState<{
    target: string;
    fromProp: string;
  } | null>(null);
  const activeWorkspaceId =
    pendingWorkspace && pendingWorkspace.fromProp === initialActiveWorkspaceId
      ? pendingWorkspace.target
      : initialActiveWorkspaceId ||
        initialWorkspaces[0]?.id ||
        "all-companies";

  const [isSidebarCollapsed, setIsSidebarCollapsed] =
    React.useState<boolean>(false);
  const [isQuickCaptureOpen, setIsQuickCaptureOpen] =
    React.useState<boolean>(false);
  const [quickCaptureType, setQuickCaptureType] =
    React.useState<QuickCaptureRecordType>("money_out");
  const [isSearchOpen, setIsSearchOpen] = React.useState<boolean>(false);
  const [isMoreOpen, setIsMoreOpen] = React.useState<boolean>(false);

  React.useEffect(() => {
    syncModuleCacheOwner(initialUser.id);
  }, [initialUser.id]);

  React.useEffect(() => {
    function handleRecordMutated(event: Event) {
      const detail = (
        event as CustomEvent<{ type?: string }> | undefined
      )?.detail;
      const domain = (detail?.type as MutationDomain | undefined) ?? "all";
      invalidateModulesForDomain(domain);
    }
    window.addEventListener("business-os:record-mutated", handleRecordMutated);
    return () => {
      window.removeEventListener(
        "business-os:record-mutated",
        handleRecordMutated,
      );
    };
  }, []);

  const setActiveWorkspaceId = React.useCallback(
    (id: string) => {
      const valid = initialWorkspaces.some((w) => w.id === id);
      if (!valid) return;
      setPendingWorkspace({ target: id, fromProp: initialActiveWorkspaceId });
      document.cookie = `${WORKSPACE_COOKIE}=${encodeURIComponent(
        id,
      )}; path=/; max-age=2592000; SameSite=Lax`;
      React.startTransition(() => {
        router.refresh();
      });
    },
    [initialWorkspaces, initialActiveWorkspaceId, router],
  );

  const activeWorkspace = React.useMemo(
    () =>
      initialWorkspaces.find((w) => w.id === activeWorkspaceId) ??
      initialPlatformWorkspaces.find((w) => w.id === activeWorkspaceId) ??
      initialWorkspaces[0],
    [initialWorkspaces, initialPlatformWorkspaces, activeWorkspaceId],
  );

  const scopedWorkspaceIds = React.useMemo(() => {
    if (activeWorkspace?.kind === "consolidated") {
      return initialWorkspaces
        .filter(
          (w) =>
            (w.kind === "company" || w.kind === "personal") &&
            w.status !== "suspended",
        )
        .map((w) => w.id);
    }
    return activeWorkspace && activeWorkspace.status !== "suspended"
      ? [activeWorkspace.id]
      : [];
  }, [activeWorkspace, initialWorkspaces]);

  const openQuickCapture = React.useCallback(
    (defaultType: QuickCaptureRecordType = "money_out") => {
      setQuickCaptureType(defaultType);
      setIsQuickCaptureOpen(true);
    },
    [],
  );

  const closeQuickCapture = React.useCallback(() => {
    setIsQuickCaptureOpen(false);
  }, []);

  // Global keyboard shortcuts: Cmd/Ctrl+K for Search, Shift+N for Quick Capture
  React.useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable;

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setIsSearchOpen((prev) => !prev);
        return;
      }

      if (
        !isEditable &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        event.shiftKey &&
        event.key.toLowerCase() === "n"
      ) {
        event.preventDefault();
        openQuickCapture("money_out");
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [openQuickCapture]);

  const value = React.useMemo<WorkspaceContextValue>(
    () => ({
      user: initialUser,
      workspaces: initialWorkspaces,
      platformWorkspaces: initialPlatformWorkspaces,
      activeWorkspace,
      scopedWorkspaceIds,
      r2Configured,
      isPlatformSuperAdmin,
      isSupportMode,
      supportModeReadOnly,
      setActiveWorkspaceId,
      isSidebarCollapsed,
      setIsSidebarCollapsed,
      isQuickCaptureOpen,
      openQuickCapture,
      closeQuickCapture,
      quickCaptureType,
      setQuickCaptureType,
      isSearchOpen,
      setIsSearchOpen,
      isMoreOpen,
      setIsMoreOpen,
    }),
    [
      initialUser,
      initialWorkspaces,
      initialPlatformWorkspaces,
      activeWorkspace,
      scopedWorkspaceIds,
      r2Configured,
      isPlatformSuperAdmin,
      isSupportMode,
      supportModeReadOnly,
      setActiveWorkspaceId,
      isSidebarCollapsed,
      isQuickCaptureOpen,
      openQuickCapture,
      closeQuickCapture,
      quickCaptureType,
      setQuickCaptureType,
      isSearchOpen,
      isMoreOpen,
    ],
  );

  return (
    <WorkspaceContext.Provider value={value}>
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace() {
  const ctx = React.useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error("useWorkspace must be used inside WorkspaceProvider");
  }
  return ctx;
}
