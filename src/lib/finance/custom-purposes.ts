"use client";

export interface CustomPurposeItem {
  id: string;
  label: string;
  workspaceId: string;
  createdAt: string;
}

export const DEFAULT_PAYMENT_PURPOSES = [
  "Labour",
  "Food",
  "Travel",
  "Rent",
  "Utilities",
  "Other",
] as const;

const STORAGE_KEY = "bizflow_custom_purposes_v1";

function normalizePurposeLabel(rawLabel: string): string {
  return rawLabel.trim().replace(/\s+/g, " ");
}

function resolveScopeKey(workspaceId: string): string {
  return workspaceId.trim() || "default";
}

function readAllCustomPurposes(): CustomPurposeItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CustomPurposeItem =>
        Boolean(item) &&
        typeof item.id === "string" &&
        typeof item.label === "string" &&
        typeof item.workspaceId === "string",
    );
  } catch {
    return [];
  }
}

function writeAllCustomPurposes(items: CustomPurposeItem[]): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, 200)));
    return true;
  } catch {
    return false;
  }
}

export function listCustomPurposesForWorkspace(
  workspaceId: string,
): CustomPurposeItem[] {
  const scope = resolveScopeKey(workspaceId);
  return readAllCustomPurposes().filter((p) => p.workspaceId === scope);
}

/**
 * Validates, deduplicates (case-insensitive across defaults and workspace custom purposes),
 * persists to localStorage, and returns the canonical label to select.
 */
export function resolveAndSaveCustomPurpose(
  workspaceId: string,
  rawLabel: string,
): {
  items: CustomPurposeItem[];
  selectedLabel: string;
  created: boolean;
  error?: string;
} {
  const clean = normalizePurposeLabel(rawLabel);
  const scope = resolveScopeKey(workspaceId);
  if (!clean) {
    return {
      items: listCustomPurposesForWorkspace(scope),
      selectedLabel: "",
      created: false,
      error: "Enter a custom purpose name.",
    };
  }

  const lower = clean.toLowerCase();
  const defaultMatch = DEFAULT_PAYMENT_PURPOSES.find(
    (d) => d.toLowerCase() === lower,
  );
  if (defaultMatch) {
    return {
      items: listCustomPurposesForWorkspace(scope),
      selectedLabel: defaultMatch,
      created: false,
    };
  }

  const all = readAllCustomPurposes();
  const existing = all.find(
    (p) => p.workspaceId === scope && p.label.toLowerCase() === lower,
  );
  if (existing) {
    return {
      items: all.filter((p) => p.workspaceId === scope),
      selectedLabel: existing.label,
      created: false,
    };
  }

  all.unshift({
    id: `purpose-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    label: clean,
    workspaceId: scope,
    createdAt: new Date().toISOString(),
  });
  const ok = writeAllCustomPurposes(all);
  if (!ok) {
    return {
      items: listCustomPurposesForWorkspace(scope),
      selectedLabel: "",
      created: false,
      error: "Unable to save custom purpose. Check browser/app storage.",
    };
  }
  return {
    items: all.filter((p) => p.workspaceId === scope),
    selectedLabel: clean,
    created: true,
  };
}

export function saveCustomPurposeForWorkspace(
  workspaceId: string,
  rawLabel: string,
): CustomPurposeItem[] {
  return resolveAndSaveCustomPurpose(workspaceId, rawLabel).items;
}

export function renameCustomPurposeForWorkspace(
  workspaceId: string,
  id: string,
  nextRawLabel: string,
): CustomPurposeItem[] {
  const clean = normalizePurposeLabel(nextRawLabel);
  const scope = resolveScopeKey(workspaceId);
  if (!clean) return listCustomPurposesForWorkspace(scope);

  const lower = clean.toLowerCase();
  const duplicateDefault = DEFAULT_PAYMENT_PURPOSES.some(
    (d) => d.toLowerCase() === lower,
  );
  const all = readAllCustomPurposes();
  const duplicateCustom = all.some(
    (p) =>
      p.workspaceId === scope &&
      p.id !== id &&
      p.label.toLowerCase() === lower,
  );
  if (duplicateDefault || duplicateCustom) {
    return all.filter((p) => p.workspaceId === scope);
  }

  const updated = all.map((p) =>
    p.id === id && p.workspaceId === scope ? { ...p, label: clean } : p,
  );
  writeAllCustomPurposes(updated);
  return updated.filter((p) => p.workspaceId === scope);
}

export function deleteCustomPurposeForWorkspace(
  workspaceId: string,
  id: string,
): CustomPurposeItem[] {
  const scope = resolveScopeKey(workspaceId);
  const all = readAllCustomPurposes().filter(
    (p) => !(p.id === id && p.workspaceId === scope),
  );
  writeAllCustomPurposes(all);
  return all.filter((p) => p.workspaceId === scope);
}
