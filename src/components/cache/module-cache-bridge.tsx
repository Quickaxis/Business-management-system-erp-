"use client";

import * as React from "react";
import { useWorkspace } from "@/context/workspace-context";
import {
  makeModuleCacheScopeKey,
  readModuleCache,
  subscribeModuleCache,
  useSyncModuleCache,
  type CachedModulePayload,
  type ModuleCacheKey,
} from "@/lib/cache/module-data-cache";

export function useCachedModuleSnapshot<T>(
  moduleKey: ModuleCacheKey,
  variantKey?: string,
): CachedModulePayload<T> | null {
  const { user, activeWorkspace, scopedWorkspaceIds } = useWorkspace();
  const scopeIdsKey = scopedWorkspaceIds.join(",");

  const getSnapshot = React.useCallback((): CachedModulePayload<T> | null => {
    const ids = scopeIdsKey ? scopeIdsKey.split(",") : [];
    return readModuleCache<T>(
      user.id,
      activeWorkspace.id,
      ids,
      moduleKey,
      variantKey,
    );
  }, [user.id, activeWorkspace.id, scopeIdsKey, moduleKey, variantKey]);

  return React.useSyncExternalStore(
    subscribeModuleCache,
    getSnapshot,
    () => null,
  );
}

export function ModuleCacheSync<T>({
  moduleKey,
  variantKey,
  data,
  schemaPending,
  errorMessage,
}: {
  moduleKey: ModuleCacheKey;
  variantKey?: string;
  data: T;
  schemaPending: boolean;
  errorMessage?: string;
}) {
  const { user, activeWorkspace, scopedWorkspaceIds } = useWorkspace();
  useSyncModuleCache({
    userId: user.id,
    activeWorkspaceId: activeWorkspace.id,
    scopedWorkspaceIds,
    moduleKey,
    variantKey,
    data,
    schemaPending,
    errorMessage,
  });
  return null;
}

export function BackgroundSyncBanner() {
  return (
    <div className="mb-2 flex justify-end">
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--muted-foreground)] shadow-2xs">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--sidebar-accent)]" />
        Updating…
      </span>
    </div>
  );
}

export { makeModuleCacheScopeKey };

