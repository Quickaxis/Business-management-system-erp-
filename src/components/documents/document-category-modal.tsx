"use client";

import * as React from "react";
import {
  Archive,
  Edit3,
  FolderPlus,
  Loader2,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  archiveDocumentCategoryAction,
  createDocumentCategoryAction,
  deleteDocumentCategoryAction,
  updateDocumentCategoryAction,
} from "@/lib/actions/business-actions";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import { DOCUMENT_CATEGORIES } from "@/lib/validation/business-constants";
import type {
  DocumentCategory,
  DocumentMetadataRecord,
  Workspace,
  WorkspaceDocumentCategory,
} from "@/types/workspace";

const ICON_OPTIONS = [
  { id: "folder", label: "Folder" },
  { id: "file", label: "Document" },
  { id: "receipt", label: "Receipt" },
  { id: "shield", label: "Legal / KYC" },
  { id: "landmark", label: "Bank / Tax" },
  { id: "building", label: "Property" },
] as const;

const COLOR_OPTIONS = [
  { id: "slate", label: "Slate", hex: "#475569" },
  { id: "forest", label: "Forest Green", hex: "#15803d" },
  { id: "coral", label: "Coral", hex: "#dc2626" },
  { id: "amber", label: "Amber", hex: "#b45309" },
  { id: "blue", label: "Blue", hex: "#1d4ed8" },
] as const;

export function DocumentCategoryModal({
  open,
  onClose,
  workspaces,
  defaultWorkspaceId,
  categoriesByWorkspace,
  documents,
  onCategoryCreated,
  onMutated,
}: {
  open: boolean;
  onClose: () => void;
  workspaces: Workspace[];
  defaultWorkspaceId: string;
  categoriesByWorkspace: Record<string, WorkspaceDocumentCategory[]>;
  documents: DocumentMetadataRecord[];
  onCategoryCreated?: (cat: WorkspaceDocumentCategory) => void;
  onMutated?: () => void;
}) {
  const writableWorkspaces = React.useMemo(
    () =>
      workspaces.filter(
        (w) => w.kind !== "consolidated" && w.status !== "suspended",
      ),
    [workspaces],
  );

  const [workspaceId, setWorkspaceId] = React.useState(
    defaultWorkspaceId || writableWorkspaces[0]?.id || "",
  );
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [name, setName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [icon, setIcon] = React.useState("folder");
  const [color, setColor] = React.useState("slate");
  const [saving, setSaving] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const [msg, setMsg] = React.useState<string | null>(null);

  const [deletingCategory, setDeletingCategory] =
    React.useState<WorkspaceDocumentCategory | null>(null);
  const [reassignTarget, setReassignTarget] = React.useState<string>("other");

  const wsCategories = categoriesByWorkspace[workspaceId] ?? [];

  function startEdit(cat: WorkspaceDocumentCategory) {
    setEditingId(cat.id);
    setName(cat.name);
    setDescription(cat.description ?? "");
    setIcon(cat.icon ?? "folder");
    setColor(cat.color ?? "slate");
    setErr(null);
    setMsg(null);
  }

  function resetForm() {
    setEditingId(null);
    setName("");
    setDescription("");
    setIcon("folder");
    setColor("slate");
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving || !workspaceId) return;
    setSaving(true);
    setErr(null);
    setMsg(null);

    const res = editingId
      ? await updateDocumentCategoryAction({
          workspaceId,
          categoryId: editingId,
          name,
          description: description || null,
          icon,
          color,
        })
      : await createDocumentCategoryAction({
          workspaceId,
          name,
          description: description || null,
          icon,
          color,
        });

    setSaving(false);
    if (res.status === "error") {
      setErr(res.message ?? "Unable to save category.");
      return;
    }

    if (!editingId && res.data) {
      onCategoryCreated?.(res.data);
    }
    setMsg(res.message ?? "Category saved.");
    resetForm();
    invalidateModulesForDomain("document");
    onMutated?.();
  }

  async function handleArchiveToggle(cat: WorkspaceDocumentCategory) {
    setErr(null);
    setMsg(null);
    const res = await archiveDocumentCategoryAction({
      workspaceId: cat.workspaceId,
      categoryId: cat.id,
      archived: !cat.archived,
    });
    if (res.status === "error") {
      setErr(res.message ?? "Unable to update category.");
      return;
    }
    setMsg(res.message ?? "Category updated.");
    invalidateModulesForDomain("document");
    onMutated?.();
  }

  async function handleConfirmDelete() {
    if (!deletingCategory) return;
    const inUseCount = documents.filter(
      (d) =>
        d.workspaceId === deletingCategory.workspaceId &&
        d.customCategoryId === deletingCategory.id,
    ).length;

    let reassignToCategory: DocumentCategory | undefined;
    let reassignToCustomCategoryId: string | undefined;

    if (inUseCount > 0) {
      if (reassignTarget.startsWith("custom:")) {
        reassignToCategory = "other";
        reassignToCustomCategoryId = reassignTarget.slice(7);
      } else {
        reassignToCategory = reassignTarget as DocumentCategory;
      }
    }

    setSaving(true);
    setErr(null);
    const res = await deleteDocumentCategoryAction({
      workspaceId: deletingCategory.workspaceId,
      categoryId: deletingCategory.id,
      reassignToCategory,
      reassignToCustomCategoryId,
    });
    setSaving(false);

    if (res.status === "error") {
      setErr(res.message ?? "Unable to delete category.");
      return;
    }

    setDeletingCategory(null);
    setMsg(res.message ?? "Category deleted.");
    invalidateModulesForDomain("document");
    onMutated?.();
  }

  const inUseCountForDeleting = deletingCategory
    ? documents.filter(
        (d) =>
          d.workspaceId === deletingCategory.workspaceId &&
          d.customCategoryId === deletingCategory.id,
      ).length
    : 0;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FolderPlus className="h-4 w-4" />
            {editingId ? "Edit Custom Category" : "Create Document Category"}
          </DialogTitle>
          <DialogDescription>
            Custom categories are private to General or the selected company.
            Protected system categories cannot be deleted.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium">Source *</label>
            <select
              value={workspaceId}
              onChange={(e) => {
                setWorkspaceId(e.target.value);
                resetForm();
              }}
              className={SELECT_CONTROL_CLASS}
              disabled={Boolean(editingId)}
            >
              {writableWorkspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.kind === "personal" ? "General (Personal)" : w.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium">
              Category Name *
            </label>
            <Input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Land Registry, Employee KYC, Bank Statements"
              maxLength={60}
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium">
              Description (Optional)
            </label>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Short note on what belongs here..."
              maxLength={200}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium">
                Icon (Optional)
              </label>
              <select
                value={icon}
                onChange={(e) => setIcon(e.target.value)}
                className={SELECT_CONTROL_CLASS}
              >
                {ICON_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">
                Colour (Optional)
              </label>
              <select
                value={color}
                onChange={(e) => setColor(e.target.value)}
                className={SELECT_CONTROL_CLASS}
              >
                {COLOR_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {err && (
            <p className="rounded-lg bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
              {err}
            </p>
          )}
          {msg && (
            <p className="rounded-lg bg-[var(--money-in-bg)] px-3 py-2 text-xs text-[var(--money-in-text)]">
              {msg}
            </p>
          )}

          <div className="flex justify-end gap-2">
            {editingId && (
              <Button type="button" variant="outline" onClick={resetForm}>
                Cancel Edit
              </Button>
            )}
            <Button type="submit" disabled={saving || !name.trim()}>
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {editingId ? "Save Changes" : "Create Category"}
            </Button>
          </div>
        </form>

        {/* Existing Custom Categories for selected source */}
        <div className="border-t border-[var(--border)] pt-3 space-y-2">
          <div className="text-xs font-semibold text-[var(--foreground)]">
            Custom Categories in this Source ({wsCategories.length})
          </div>
          {wsCategories.length === 0 ? (
            <p className="text-xs text-[var(--muted-foreground)]">
              No custom categories created here yet.
            </p>
          ) : (
            <div className="max-h-52 overflow-y-auto divide-y divide-[var(--border)] rounded-xl border border-[var(--border)]">
              {wsCategories.map((cat) => {
                const count = documents.filter(
                  (d) =>
                    d.workspaceId === cat.workspaceId &&
                    d.customCategoryId === cat.id,
                ).length;
                return (
                  <div
                    key={cat.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-medium text-[var(--foreground)]">
                        <span className="truncate">{cat.name}</span>
                        <Badge variant="neutral" className="h-4 px-1.5 text-[10px]">
                          {count}
                        </Badge>
                        {cat.archived && (
                          <Badge variant="yellow" className="h-4 px-1.5 text-[10px]">
                            Archived
                          </Badge>
                        )}
                      </div>
                      {cat.description && (
                        <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                          {cat.description}
                        </div>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => startEdit(cat)}
                        title="Rename / edit"
                        className="rounded-md p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)] hover:text-[var(--foreground)] cursor-pointer"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleArchiveToggle(cat)}
                        title={cat.archived ? "Restore" : "Archive"}
                        className="rounded-md p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)] hover:text-[var(--foreground)] cursor-pointer"
                      >
                        {cat.archived ? (
                          <RotateCcw className="h-3.5 w-3.5" />
                        ) : (
                          <Archive className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDeletingCategory(cat);
                          setReassignTarget("other");
                          setErr(null);
                        }}
                        title="Delete category"
                        className="rounded-md p-1.5 text-[var(--money-out-text)] hover:bg-[var(--money-out-bg)] cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Reassignment confirmation when deleting a category */}
        {deletingCategory && (
          <div className="rounded-xl border border-[var(--pending-border)] bg-[var(--pending-bg)] p-3 space-y-2 text-xs">
            <div className="font-semibold text-[var(--foreground)]">
              Delete &ldquo;{deletingCategory.name}&rdquo;?
            </div>
            {inUseCountForDeleting > 0 ? (
              <div className="space-y-2">
                <p className="text-[var(--pending-text)]">
                  {inUseCountForDeleting} document(s) currently use this category.
                  Choose a replacement category before deleting:
                </p>
                <select
                  value={reassignTarget}
                  onChange={(e) => setReassignTarget(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                >
                  {DOCUMENT_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c.replaceAll("_", " ")} (System)
                    </option>
                  ))}
                  {wsCategories
                    .filter((c) => c.id !== deletingCategory.id && !c.archived)
                    .map((c) => (
                      <option key={c.id} value={`custom:${c.id}`}>
                        {c.name} (Custom)
                      </option>
                    ))}
                </select>
              </div>
            ) : (
              <p className="text-[var(--muted-foreground)]">
                No documents use this category. It will be permanently removed.
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setDeletingCategory(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                variant="danger"
                disabled={saving}
                onClick={() => void handleConfirmDelete()}
              >
                {inUseCountForDeleting > 0
                  ? "Reassign & Delete"
                  : "Delete Category"}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
