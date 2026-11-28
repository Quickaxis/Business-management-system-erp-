"use client";

import * as React from "react";
import { shouldCacheModulePayload } from "../data/query-error-utils.ts";

export type ModuleCacheKey =
  | "dashboard"
  | "people"
  | "money"
  | "leads"
  | "projects"
  | "tasks"
  | "documents"
  | "reports"
  | "activity"
  | "settings"
  | "personal";

export interface CachedModulePayload<T = unknown> {
  data: T;
  schemaPending: boolean;
  cachedAt: number;
  scopeKey: string;
}

const PRELOAD_FRESH_MS = 45_000;
const CACHE_MAX_AGE_MS = 10 * 60_000;

let activeOwnerUserId: string | null = null;
const moduleCache = new Map<string, CachedModulePayload<unknown>>();
const inFlightPreloads = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();

function emitCacheChange() {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeModuleCache(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function makeModuleCacheScopeKey(
  userId: string,
  activeWorkspaceId: string,
  scopedWorkspaceIds: readonly string[],
): string {
  return `${userId}::${activeWorkspaceId}::${[...scopedWorkspaceIds].sort().join(",")}`;
}

function makeEntryKey(
  scopeKey: string,
  moduleKey: ModuleCacheKey,
  variantKey?: string,
): string {
  return variantKey
    ? `${scopeKey}::${moduleKey}::${variantKey}`
    : `${scopeKey}::${moduleKey}`;
}

/**
 * Ensures the volatile in-memory cache always belongs to the currently authenticated user.
 * Clears all private cached entries immediately if the user changes or logs out.
 */
export function syncModuleCacheOwner(userId: string | null): void {
  if (userId === activeOwnerUserId) return;
  moduleCache.clear();
  inFlightPreloads.clear();
  activeOwnerUserId = userId;
  emitCacheChange();
}

export function clearAllModuleCache(): void {
  moduleCache.clear();
  inFlightPreloads.clear();
  activeOwnerUserId = null;
  emitCacheChange();
}

export function readModuleCache<T>(
  userId: string | null | undefined,
  activeWorkspaceId: string | null | undefined,
  scopedWorkspaceIds: readonly string[],
  moduleKey: ModuleCacheKey,
  variantKey?: string,
): CachedModulePayload<T> | null {
  if (!userId || !activeWorkspaceId) return null;
  if (activeOwnerUserId !== null && activeOwnerUserId !== userId) {
    return null;
  }
  const scopeKey = makeModuleCacheScopeKey(
    userId,
    activeWorkspaceId,
    scopedWorkspaceIds,
  );
  const entryKey = makeEntryKey(scopeKey, moduleKey, variantKey);
  const entry = moduleCache.get(entryKey);
  if (!entry) return null;

  if (Date.now() - entry.cachedAt > CACHE_MAX_AGE_MS) {
    moduleCache.delete(entryKey);
    return null;
  }
  return entry as CachedModulePayload<T>;
}

export function writeModuleCache<T>(
  userId: string,
  activeWorkspaceId: string,
  scopedWorkspaceIds: readonly string[],
  moduleKey: ModuleCacheKey,
  data: T,
  schemaPending: boolean,
  variantKey?: string,
): void {
  if (!userId || !activeWorkspaceId) return;
  if (!shouldCacheModulePayload({ schemaPending })) {
    invalidateModuleCache([moduleKey]);
    return;
  }
  syncModuleCacheOwner(userId);
  const scopeKey = makeModuleCacheScopeKey(
    userId,
    activeWorkspaceId,
    scopedWorkspaceIds,
  );
  const entryKey = makeEntryKey(scopeKey, moduleKey, variantKey);
  moduleCache.set(entryKey, {
    data,
    schemaPending,
    cachedAt: Date.now(),
    scopeKey,
  });
  emitCacheChange();
}

export function invalidateModuleCache(modules?: readonly ModuleCacheKey[]): void {
  if (!modules || modules.length === 0) {
    moduleCache.clear();
    emitCacheChange();
    return;
  }
  const targetSet = new Set<string>(modules);
  let changed = false;
  for (const key of moduleCache.keys()) {
    const parts = key.split("::");
    const mod = parts[3];
    if (mod && targetSet.has(mod)) {
      moduleCache.delete(key);
      changed = true;
    }
  }
  if (changed) {
    emitCacheChange();
  }
}

export type MutationDomain =
  | "person"
  | "upi"
  | "transaction"
  | "obligation"
  | "lead"
  | "project"
  | "task"
  | "document"
  | "note"
  | "category"
  | "workspace"
  | "all";

const DOMAIN_INVALIDATION_MAP: Record<MutationDomain, readonly ModuleCacheKey[]> = {
  person: ["people", "dashboard", "money", "documents", "tasks", "reports", "activity"],
  upi: ["people", "activity"],
  transaction: ["money", "dashboard", "people", "projects", "reports", "personal", "activity"],
  obligation: ["money", "dashboard", "people", "reports", "personal", "activity"],
  lead: ["leads", "dashboard", "documents", "tasks", "activity"],
  project: ["projects", "money", "documents", "tasks", "activity"],
  task: ["tasks", "dashboard", "projects", "activity"],
  document: ["documents", "money", "people", "activity"],
  note: ["documents", "activity"],
  category: ["settings", "money", "reports", "activity"],
  workspace: [
    "dashboard",
    "people",
    "money",
    "leads",
    "projects",
    "tasks",
    "documents",
    "reports",
    "activity",
    "settings",
    "personal",
  ],
  all: [
    "dashboard",
    "people",
    "money",
    "leads",
    "projects",
    "tasks",
    "documents",
    "reports",
    "activity",
    "settings",
    "personal",
  ],
};

export function invalidateModulesForDomain(domain: MutationDomain): void {
  invalidateModuleCache(DOMAIN_INVALIDATION_MAP[domain]);
}

export function getModuleCacheKeyForHref(href: string): ModuleCacheKey | null {
  const path = href.split("?")[0];
  switch (path) {
    case "/":
      return "dashboard";
    case "/people":
      return "people";
    case "/money":
      return "money";
    case "/leads":
      return "leads";
    case "/projects":
      return "projects";
    case "/tasks":
      return "tasks";
    case "/documents":
      return "documents";
    case "/reports":
      return "reports";
    case "/activity":
      return "activity";
    case "/settings":
      return "settings";
    case "/personal":
      return "personal";
    default:
      return null;
  }
}

export async function preloadModuleData({
  userId,
  activeWorkspaceId,
  scopedWorkspaceIds,
  moduleKey,
  variantKey,
}: {
  userId: string;
  activeWorkspaceId: string;
  scopedWorkspaceIds: readonly string[];
  moduleKey: ModuleCacheKey;
  variantKey?: string;
}): Promise<void> {
  if (!userId || !activeWorkspaceId || typeof window === "undefined") return;
  syncModuleCacheOwner(userId);

  const existing = readModuleCache(
    userId,
    activeWorkspaceId,
    scopedWorkspaceIds,
    moduleKey,
    variantKey,
  );
  if (existing && Date.now() - existing.cachedAt < PRELOAD_FRESH_MS) {
    return;
  }

  const scopeKey = makeModuleCacheScopeKey(
    userId,
    activeWorkspaceId,
    scopedWorkspaceIds,
  );
  const entryKey = makeEntryKey(scopeKey, moduleKey, variantKey);
  const running = inFlightPreloads.get(entryKey);
  if (running) return running;

  const task = (async () => {
    try {
      const res = await fetch(
        `/api/modules/preload?module=${encodeURIComponent(moduleKey)}`,
        {
          credentials: "same-origin",
          cache: "no-store",
        },
      );
      if (!res.ok) return;
      const json = (await res.json()) as {
        userId?: string;
        activeWorkspaceId?: string;
        scopedWorkspaceIds?: string[];
        data?: unknown;
        schemaPending?: boolean;
        errorMessage?: string;
        error?: string;
      };

      // Strictly discard stale responses if user or workspace scope switched while in-flight
      if (
        !json.userId ||
        json.userId !== activeOwnerUserId ||
        json.activeWorkspaceId !== activeWorkspaceId ||
        makeModuleCacheScopeKey(
          json.userId,
          json.activeWorkspaceId,
          json.scopedWorkspaceIds ?? [],
        ) !== scopeKey
      ) {
        return;
      }

      if (
        json.data !== undefined &&
        shouldCacheModulePayload({
          schemaPending: json.schemaPending,
          errorMessage: json.errorMessage ?? json.error,
        })
      ) {
        writeModuleCache(
          userId,
          activeWorkspaceId,
          scopedWorkspaceIds,
          moduleKey,
          json.data,
          Boolean(json.schemaPending),
          variantKey,
        );
      }
    } catch {
      // Background preload failure is non-fatal
    } finally {
      inFlightPreloads.delete(entryKey);
    }
  })();

  inFlightPreloads.set(entryKey, task);
  return task;
}

/**
 * React hook for SSR-rendered pages to write fresh authoritative server data
 * into the volatile user+workspace-scoped in-memory cache after commit.
 */
export function useSyncModuleCache<T>({
  userId,
  activeWorkspaceId,
  scopedWorkspaceIds,
  moduleKey,
  variantKey,
  data,
  schemaPending,
  errorMessage,
}: {
  userId: string;
  activeWorkspaceId: string;
  scopedWorkspaceIds: readonly string[];
  moduleKey: ModuleCacheKey;
  variantKey?: string;
  data: T;
  schemaPending: boolean;
  errorMessage?: string;
}): void {
  const scopeIdsKey = scopedWorkspaceIds.join(",");
  React.useEffect(() => {
    if (!shouldCacheModulePayload({ schemaPending, errorMessage })) {
      invalidateModuleCache([moduleKey]);
      return;
    }
    const ids = scopeIdsKey ? scopeIdsKey.split(",") : [];
    writeModuleCache(
      userId,
      activeWorkspaceId,
      ids,
      moduleKey,
      data,
      schemaPending,
      variantKey,
    );
  }, [
    userId,
    activeWorkspaceId,
    scopeIdsKey,
    moduleKey,
    variantKey,
    data,
    schemaPending,
    errorMessage,
  ]);
}

