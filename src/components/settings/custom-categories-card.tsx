"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Edit3,
  Loader2,
  Lock,
  Plus,
  RotateCcw,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useWorkspace } from "@/context/workspace-context";
import {
  archiveWorkspaceCategoryAction,
  createWorkspaceCategoryAction,
  deleteWorkspaceCategoryAction,
  updateWorkspaceCategoryAction,
} from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import {
  MONEY_IN_CATEGORY_GROUPS,
  MONEY_OUT_CATEGORY_GROUPS,
} from "@/lib/validation/business-constants";
import type { WorkspaceCustomCategory } from "@/types/workspace";

export function CustomCategoriesCard({
  initialCategoriesByWorkspace,
}: {
  initialCategoriesByWorkspace: Record<string, WorkspaceCustomCategory[]>;
}) {
  const router = useRouter();
  const { workspaces, activeWorkspace } = useWorkspace();
  const selectableWorkspaces = React.useMemo(
    () => workspaces.filter((w) => w.kind !== "consolidated"),
    [workspaces],
  );

  const [selectedWorkspaceId, setSelectedWorkspaceId] = React.useState(() =>
    activeWorkspace.kind !== "consolidated"
      ? activeWorkspace.id
      : selectableWorkspaces[0]?.id ?? "",
  );
  const [direction, setDirection] = React.useState<"out" | "in">("out");
  const [localMutations, setLocalMutations] = React.useState<{
    fromProp: Record<string, WorkspaceCustomCategory[]>;
    data: Record<string, WorkspaceCustomCategory[]>;
  } | null>(null);

  const categoriesMap =
    localMutations && localMutations.fromProp === initialCategoriesByWorkspace
      ? localMutations.data
      : initialCategoriesByWorkspace;

  function updateCategoriesMap(
    updater: (
      prev: Record<string, WorkspaceCustomCategory[]>,
    ) => Record<string, WorkspaceCustomCategory[]>,
  ) {
    setLocalMutations((prev) => {
      const base =
        prev && prev.fromProp === initialCategoriesByWorkspace
          ? prev.data
          : initialCategoriesByWorkspace;
      return {
        fromProp: initialCategoriesByWorkspace,
        data: updater(base),
      };
    });
  }

  const [newName, setNewName] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editingName, setEditingName] = React.useState("");
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [showDefaults, setShowDefaults] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{
    type: "error" | "success";
    message: string;
  } | null>(null);

  const selectedWorkspace = selectableWorkspaces.find(
    (w) => w.id === selectedWorkspaceId,
  );

  const customList = React.useMemo(() => {
    if (!selectedWorkspaceId) return [];
    return (categoriesMap[selectedWorkspaceId] ?? []).filter(
      (c) => c.direction === direction,
    );
  }, [categoriesMap, selectedWorkspaceId, direction]);

  const defaultGroups =
    direction === "in" ? MONEY_IN_CATEGORY_GROUPS : MONEY_OUT_CATEGORY_GROUPS;

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedWorkspaceId || saving) return;
    setSaving(true);
    setFeedback(null);
    const res = await createWorkspaceCategoryAction({
      workspaceId: selectedWorkspaceId,
      direction,
      name: newName,
    });
    setSaving(false);
    if (res.status === "error" || !res.data) {
      setFeedback({
        type: "error",
        message: res.message ?? "Unable to create category.",
      });
      return;
    }
    const created = res.data;
    updateCategoriesMap((prev) => ({
      ...prev,
      [created.workspaceId]: [created, ...(prev[created.workspaceId] ?? [])],
    }));
    setNewName("");
    setFeedback({
      type: "success",
      message: res.message ?? "Category added.",
    });
    invalidateModulesForDomain("category");
    router.refresh();
  }

  async function handleSaveEdit(categoryId: string) {
    if (!selectedWorkspaceId || busyId) return;
    setBusyId(categoryId);
    setFeedback(null);
    const res = await updateWorkspaceCategoryAction({
      workspaceId: selectedWorkspaceId,
      categoryId,
      name: editingName,
    });
    setBusyId(null);
    if (res.status === "error" || !res.data) {
      setFeedback({
        type: "error",
        message: res.message ?? "Unable to update category.",
      });
      return;
    }
    const updated = res.data;
    updateCategoriesMap((prev) => ({
      ...prev,
      [selectedWorkspaceId]: (prev[selectedWorkspaceId] ?? []).map((c) =>
        c.id === updated.id ? updated : c,
      ),
    }));
    setEditingId(null);
    setEditingName("");
    setFeedback({
      type: "success",
      message: res.message ?? "Category updated.",
    });
    invalidateModulesForDomain("category");
    router.refresh();
  }

  async function handleToggleArchive(item: WorkspaceCustomCategory) {
    if (!selectedWorkspaceId || busyId) return;
    setBusyId(item.id);
    setFeedback(null);
    const res = await archiveWorkspaceCategoryAction({
      workspaceId: selectedWorkspaceId,
      categoryId: item.id,
      archived: !item.archived,
    });
    setBusyId(null);
    if (res.status === "error" || !res.data) {
      setFeedback({
        type: "error",
        message: res.message ?? "Unable to update category status.",
      });
      return;
    }
    const updated = res.data;
    updateCategoriesMap((prev) => ({
      ...prev,
      [selectedWorkspaceId]: (prev[selectedWorkspaceId] ?? []).map((c) =>
        c.id === updated.id ? updated : c,
      ),
    }));
    setFeedback({
      type: "success",
      message: res.message ?? "Category status updated.",
    });
    invalidateModulesForDomain("category");
    router.refresh();
  }

  async function handleDelete(item: WorkspaceCustomCategory) {
    if (!selectedWorkspaceId || busyId) return;
    setBusyId(item.id);
    setFeedback(null);
    const res = await deleteWorkspaceCategoryAction({
      workspaceId: selectedWorkspaceId,
      categoryId: item.id,
    });
    setBusyId(null);
    if (res.status === "error") {
      setFeedback({
        type: "error",
        message: res.message ?? "Unable to delete category.",
      });
      return;
    }
    updateCategoriesMap((prev) => ({
      ...prev,
      [selectedWorkspaceId]: (prev[selectedWorkspaceId] ?? []).filter(
        (c) => c.id !== item.id,
      ),
    }));
    setFeedback({
      type: "success",
      message: res.message ?? "Category deleted.",
    });
    invalidateModulesForDomain("category");
    router.refresh();
  }

  return (
    <Card>
      <CardHeader className="border-b border-[var(--border)]">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Tag className="h-4 w-4 text-[var(--muted-foreground)]" />
              Transaction Categories
            </CardTitle>
            <CardDescription>
              Manage custom Money In and Money Out categories per workspace. Personal and company categories remain strictly isolated, and archiving preserves all historical entries.
            </CardDescription>
          </div>
          {selectedWorkspace && (
            <Badge
              variant={
                selectedWorkspace.kind === "personal" ? "info" : "neutral"
              }
            >
              {selectedWorkspace.kind === "personal" && (
                <Lock className="mr-1 h-3 w-3" />
              )}
              {selectedWorkspace.name}
            </Badge>
          )}
        </div>
      </CardHeader>
      <CardContent className="pt-4 space-y-5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
              Workspace Scope
            </label>
            <select
              value={selectedWorkspaceId}
              onChange={(e) => {
                setSelectedWorkspaceId(e.target.value);
                setEditingId(null);
                setFeedback(null);
              }}
              className={SELECT_CONTROL_CLASS}
            >
              {selectableWorkspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name} ({ws.kind === "personal" ? "Personal" : "Company"})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--foreground)]">
              Transaction Type
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setDirection("out");
                  setEditingId(null);
                  setFeedback(null);
                }}
                className={cn(
                  "h-9 rounded-[12px] border text-xs font-semibold transition-colors cursor-pointer",
                  direction === "out"
                    ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] hover:bg-[var(--surface-subtle)]",
                )}
              >
                Money Out
              </button>
              <button
                type="button"
                onClick={() => {
                  setDirection("in");
                  setEditingId(null);
                  setFeedback(null);
                }}
                className={cn(
                  "h-9 rounded-[12px] border text-xs font-semibold transition-colors cursor-pointer",
                  direction === "in"
                    ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--foreground)] hover:bg-[var(--surface-subtle)]",
                )}
              >
                Money In
              </button>
            </div>
          </div>
        </div>

        <form onSubmit={handleCreate} className="flex flex-col gap-2 sm:flex-row">
          <Input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={`Add custom ${direction === "out" ? "Money Out" : "Money In"} category...`}
            minLength={2}
            maxLength={60}
            required
          />
          <Button
            type="submit"
            size="sm"
            disabled={saving || !selectedWorkspaceId || newName.trim().length < 2}
            className="shrink-0"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Plus className="h-3.5 w-3.5" />
            )}
            Add Category
          </Button>
        </form>

        {feedback && (
          <p
            className={cn(
              "rounded-[12px] border px-3 py-2 text-xs",
              feedback.type === "error"
                ? "border-[var(--money-out-border)] bg-[var(--money-out-bg)] text-[var(--money-out-text)]"
                : "border-[var(--money-in-border)] bg-[var(--money-in-bg)] text-[var(--money-in-text)]",
            )}
          >
            {feedback.message}
          </p>
        )}

        <div className="space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
            Custom {direction === "out" ? "Money Out" : "Money In"} Categories (
            {customList.length})
          </div>
          {customList.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[var(--border)] px-3.5 py-4 text-center text-xs text-[var(--muted-foreground)]">
              No custom categories yet for {selectedWorkspace?.name ?? "this workspace"}. Add one above or directly inside Money In / Money Out.
            </p>
          ) : (
            <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)]">
              {customList.map((item) => {
                const isEditing = editingId === item.id;
                const isBusy = busyId === item.id;
                return (
                  <div
                    key={item.id}
                    className={cn(
                      "flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs",
                      item.archived && "bg-[var(--surface-subtle)]/50 opacity-75",
                    )}
                  >
                    {isEditing ? (
                      <div className="flex flex-1 items-center gap-2">
                        <Input
                          value={editingName}
                          onChange={(e) => setEditingName(e.target.value)}
                          maxLength={60}
                          className="h-8 text-xs"
                        />
                        <Button
                          type="button"
                          size="sm"
                          disabled={isBusy || editingName.trim().length < 2}
                          onClick={() => handleSaveEdit(item.id)}
                        >
                          <Check className="h-3.5 w-3.5" />
                          Save
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setEditingId(null);
                            setEditingName("");
                          }}
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-[var(--foreground)]">
                            {item.name}
                          </span>
                          {item.archived && (
                            <Badge variant="neutral" className="text-[10px]">
                              Archived
                            </Badge>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={isBusy}
                            onClick={() => {
                              setEditingId(item.id);
                              setEditingName(item.name);
                            }}
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                            Rename
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={isBusy}
                            onClick={() => handleToggleArchive(item)}
                          >
                            {item.archived ? (
                              <>
                                <RotateCcw className="h-3.5 w-3.5" />
                                Restore
                              </>
                            ) : (
                              <>
                                <Archive className="h-3.5 w-3.5" />
                                Archive
                              </>
                            )}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={isBusy}
                            onClick={() => handleDelete(item)}
                            className="text-[var(--money-out-text)] hover:text-[var(--money-out-text)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Delete
                          </Button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="border-t border-[var(--border)] pt-3">
          <button
            type="button"
            onClick={() => setShowDefaults((prev) => !prev)}
            className="flex w-full items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/40 px-3.5 py-2.5 text-left text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--surface-subtle)] cursor-pointer"
          >
            <span>
              Default Categories (
              {defaultGroups.reduce((sum, g) => sum + g.items.length, 0)})
            </span>
            {showDefaults ? (
              <ChevronDown className="h-4 w-4 text-[var(--muted-foreground)]" />
            ) : (
              <ChevronRight className="h-4 w-4 text-[var(--muted-foreground)]" />
            )}
          </button>

          {showDefaults && (
            <div className="mt-2.5 space-y-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
              <p className="text-[11px] text-[var(--muted-foreground)]">
                Built-in system defaults available across all workspaces. These cannot be deleted.
              </p>
              <div className="flex flex-wrap gap-1.5">
                {defaultGroups.flatMap((g) =>
                  g.items.map((name) => (
                    <Badge key={name} variant="outline" className="text-[11px]">
                      {name}
                    </Badge>
                  )),
                )}
              </div>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

