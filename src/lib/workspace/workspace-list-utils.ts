import type { Workspace } from "../../types/workspace.ts";

export interface SelectableWorkspaceItem {
  workspace: Workspace;
  displayName: string;
  subtitle: string;
}

/**
 * Deduplicates workspaces strictly by actual workspace ID (never merging
 * distinct workspaces solely because their names match).
 * If two distinct workspace IDs share the same display name, appends a short
 * differentiator so the user never sees identical ambiguous rows.
 */
export function prepareSelectableWorkspaces(
  workspaces: Workspace[],
): SelectableWorkspaceItem[] {
  const seenIds = new Set<string>();
  const deduped: Workspace[] = [];

  for (const ws of workspaces) {
    if (!ws?.id || ws.kind === "consolidated" || seenIds.has(ws.id)) continue;
    seenIds.add(ws.id);
    deduped.push(ws);
  }

  const ordered = [
    ...deduped.filter((w) => w.kind === "personal"),
    ...deduped.filter((w) => w.kind === "company"),
  ];

  const baseNameCounts = new Map<string, number>();
  for (const ws of ordered) {
    const base =
      ws.kind === "personal" ? "General (Personal)" : ws.name.trim();
    const key = base.toLowerCase();
    baseNameCounts.set(key, (baseNameCounts.get(key) ?? 0) + 1);
  }

  return ordered.map((ws) => {
    const base =
      ws.kind === "personal" ? "General (Personal)" : ws.name.trim();
    const isDuplicateLabel = (baseNameCounts.get(base.toLowerCase()) ?? 0) > 1;
    const rawName = ws.name.trim();

    if (ws.kind === "personal") {
      return {
        workspace: ws,
        displayName: isDuplicateLabel
          ? rawName &&
            rawName.toLowerCase() !== "personal" &&
            rawName.toLowerCase() !== "general"
            ? `General (${rawName})`
            : `General (Personal · ${ws.id.slice(-4)})`
          : "General (Personal)",
        subtitle: "Personal workspace",
      };
    }

    return {
      workspace: ws,
      displayName: isDuplicateLabel
        ? `${rawName} (${ws.id.slice(-4)})`
        : rawName,
      subtitle: "Company workspace",
    };
  });
}
