"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ChevronRight,
  Download,
  Edit3,
  Eye,
  FileText,
  Folder,
  FolderInput,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  Info,
  LayoutGrid,
  List,
  Loader2,
  MoreHorizontal,
  Search,
  Sparkles,
  Trash2,
  UploadCloud,
} from "lucide-react";
import { DocumentBreadcrumbNav } from "@/components/documents/document-breadcrumb-nav";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  createDocumentFolderAction,
  deleteTransactionDocumentAction,
  moveDocumentFolderAction,
  moveDocumentToFolderAction,
  renameDocumentFolderAction,
  seedStarterFoldersAction,
  softDeleteDocumentFolderAction,
  touchDocumentAccessedAction,
  updateDocumentMetadataAction,
} from "@/lib/actions/business-actions";
import {
  collectDescendantFolderIds,
  getFolderBreadcrumbs,
  getFolderHierarchyStats,
  STARTER_FOLDERS_BY_SCOPE,
  wouldCreateFolderCycle,
} from "@/lib/documents/folders";
import { formatDate } from "@/lib/format";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { uploadDocumentToR2Client } from "@/lib/r2/upload-proof-client";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import type {
  DocumentCategory,
  DocumentFolderRecord,
  DocumentFolderScopeType,
  DocumentMetadataRecord,
} from "@/types/workspace";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function NestedFolderExplorer({
  workspaceId,
  scopeType,
  projectId = null,
  propertyId = null,
  collectionId = null,
  rootLabel,
  breadcrumbPrefix = [],
  onBackToParent,
  folders: initialFolders,
  documents: initialDocuments,
  r2Configured,
  virtualProjectsFolder,
  extraToolbarFilters,
  onDocumentUploaded,
}: {
  workspaceId: string;
  scopeType: DocumentFolderScopeType;
  projectId?: string | null;
  propertyId?: string | null;
  collectionId?: string | null;
  rootLabel: string;
  breadcrumbPrefix?: Array<{ label: string; onClick: () => void }>;
  onBackToParent?: () => void;
  folders: DocumentFolderRecord[];
  documents: DocumentMetadataRecord[];
  r2Configured: boolean;
  virtualProjectsFolder?: {
    projects: Array<{ id: string; name: string; status: string }>;
    onOpenProject: (projectId: string) => void;
    onNewProject?: () => void;
  };
  extraToolbarFilters?: React.ReactNode;
  onDocumentUploaded?: (doc: DocumentMetadataRecord) => void;
}) {
  const router = useRouter();
  const [folderOverrides, setFolderOverrides] = React.useState<{
    upserted: Record<string, DocumentFolderRecord>;
    deletedIds: Record<string, true>;
  }>({ upserted: {}, deletedIds: {} });

  const folders = React.useMemo(() => {
    const baseMap = new Map<string, DocumentFolderRecord>();
    for (const f of initialFolders) {
      if (!folderOverrides.deletedIds[f.id]) {
        baseMap.set(f.id, f);
      }
    }
    for (const f of Object.values(folderOverrides.upserted)) {
      if (!folderOverrides.deletedIds[f.id]) {
        baseMap.set(f.id, f);
      }
    }
    return Array.from(baseMap.values());
  }, [initialFolders, folderOverrides]);

  const [docFolderOverrides, setDocFolderOverrides] = React.useState<
    Record<string, string | null>
  >({});
  const [docTitleOverrides, setDocTitleOverrides] = React.useState<
    Record<string, string>
  >({});
  const [deletedDocIds, setDeletedDocIds] = React.useState<
    Record<string, true>
  >({});
  const documents = React.useMemo(
    () =>
      initialDocuments
        .filter((d) => !deletedDocIds[d.id])
        .map((d) => ({
          ...d,
          ...(d.id in docFolderOverrides
            ? { folderId: docFolderOverrides[d.id] }
            : {}),
          ...(d.id in docTitleOverrides
            ? { title: docTitleOverrides[d.id] }
            : {}),
        })),
    [initialDocuments, docFolderOverrides, docTitleOverrides, deletedDocIds],
  );

  const scopeKey = `${workspaceId}:${scopeType}:${projectId ?? ""}:${propertyId ?? ""}:${collectionId ?? ""}`;
  const [navState, setNavState] = React.useState<{
    scopeKey: string;
    currentFolderId: string | null;
    inVirtualProjects: boolean;
    search: string;
  }>({
    scopeKey,
    currentFolderId: null,
    inVirtualProjects: false,
    search: "",
  });

  const currentFolderId =
    navState.scopeKey === scopeKey ? navState.currentFolderId : null;
  const inVirtualProjects =
    navState.scopeKey === scopeKey ? navState.inVirtualProjects : false;
  const search = navState.scopeKey === scopeKey ? navState.search : "";

  function setCurrentFolderId(folderId: string | null) {
    setNavState((prev) => ({
      scopeKey,
      currentFolderId: folderId,
      inVirtualProjects: prev.scopeKey === scopeKey ? prev.inVirtualProjects : false,
      search: prev.scopeKey === scopeKey ? prev.search : "",
    }));
  }

  function setInVirtualProjects(val: boolean) {
    setNavState((prev) => ({
      scopeKey,
      currentFolderId: prev.scopeKey === scopeKey ? prev.currentFolderId : null,
      inVirtualProjects: val,
      search: prev.scopeKey === scopeKey ? prev.search : "",
    }));
  }

  function setSearch(val: string) {
    setNavState((prev) => ({
      scopeKey,
      currentFolderId: prev.scopeKey === scopeKey ? prev.currentFolderId : null,
      inVirtualProjects: prev.scopeKey === scopeKey ? prev.inVirtualProjects : false,
      search: val,
    }));
  }

  const [viewMode, setViewMode] = React.useState<"grid" | "list">("grid");
  const [feedback, setFeedback] = React.useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  // Create folder dialog
  const [createOpen, setCreateOpen] = React.useState(false);
  const [newFolderName, setNewFolderName] = React.useState("");
  const [creating, setCreating] = React.useState(false);

  // Rename folder dialog
  const [renameTarget, setRenameTarget] =
    React.useState<DocumentFolderRecord | null>(null);
  const [renameValue, setRenameValue] = React.useState("");
  const [renaming, setRenaming] = React.useState(false);

  // Move folder dialog
  const [moveFolderTarget, setMoveFolderTarget] =
    React.useState<DocumentFolderRecord | null>(null);
  const [moveFolderDestId, setMoveFolderDestId] = React.useState<string>("");
  const [movingFolder, setMovingFolder] = React.useState(false);

  // Move file dialog
  const [moveFileTarget, setMoveFileTarget] =
    React.useState<DocumentMetadataRecord | null>(null);
  const [moveFileDestId, setMoveFileDestId] = React.useState<string>("");
  const [movingFile, setMovingFile] = React.useState(false);

  // Rename file dialog
  const [renameFileTarget, setRenameFileTarget] =
    React.useState<DocumentMetadataRecord | null>(null);
  const [renameFileValue, setRenameFileValue] = React.useState("");
  const [renamingFile, setRenamingFile] = React.useState(false);

  // Delete file confirmation dialog (soft-delete to Recycle Bin)
  const [deleteFileTarget, setDeleteFileTarget] =
    React.useState<DocumentMetadataRecord | null>(null);
  const [deletingFile, setDeletingFile] = React.useState(false);

  // Folder details & soft-delete confirmation dialogs
  const [folderDetailsTarget, setFolderDetailsTarget] =
    React.useState<DocumentFolderRecord | null>(null);
  const [deleteFolderTarget, setDeleteFolderTarget] =
    React.useState<DocumentFolderRecord | null>(null);
  const [deletingFolder, setDeletingFolder] = React.useState(false);

  // Upload files dialog
  const [uploadOpen, setUploadOpen] = React.useState(false);
  const [uploadFiles, setUploadFiles] = React.useState<File[]>([]);
  const [uploadCategory, setUploadCategory] =
    React.useState<DocumentCategory>("other");
  const [uploading, setUploading] = React.useState(false);

  // Starter folders seeding
  const [seeding, setSeeding] = React.useState(false);

  const scopedFolders = React.useMemo(
    () =>
      folders.filter(
        (f) =>
          f.workspaceId === workspaceId &&
          f.scopeType === scopeType &&
          (f.projectId ?? null) === (projectId ?? null) &&
          (f.propertyId ?? null) === (propertyId ?? null) &&
          (f.collectionId ?? null) === (collectionId ?? null),
      ),
    [folders, workspaceId, scopeType, projectId, propertyId, collectionId],
  );

  const breadcrumbs = React.useMemo(
    () => getFolderBreadcrumbs(scopedFolders, currentFolderId),
    [scopedFolders, currentFolderId],
  );

  const q = search.trim().toLowerCase();

  const childFolders = React.useMemo(() => {
    const list = scopedFolders.filter(
      (f) => (f.parentFolderId ?? null) === currentFolderId,
    );
    if (!q) return list;
    return list.filter((f) => f.name.toLowerCase().includes(q));
  }, [scopedFolders, currentFolderId, q]);

  const currentFiles = React.useMemo(() => {
    const list = documents.filter((d) => {
      const folderId = d.folderId ?? null;
      return folderId === currentFolderId;
    });
    if (!q) return list;
    return list.filter(
      (d) =>
        (d.title || "").toLowerCase().includes(q) ||
        d.fileName.toLowerCase().includes(q),
    );
  }, [documents, currentFolderId, q]);

  function getFolderStats(folderId: string) {
    const subCount = scopedFolders.filter(
      (f) => f.parentFolderId === folderId,
    ).length;
    const fileCount = documents.filter((d) => d.folderId === folderId).length;
    return { subCount, fileCount };
  }

  function handleBack() {
    if (inVirtualProjects) {
      setInVirtualProjects(false);
      return;
    }
    if (currentFolderId) {
      const cur = scopedFolders.find((f) => f.id === currentFolderId);
      setCurrentFolderId(cur?.parentFolderId ?? null);
      return;
    }
    onBackToParent?.();
  }

  async function handleCreateFolder(e: React.FormEvent) {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    setCreating(true);
    setFeedback(null);
    const res = await createDocumentFolderAction({
      workspaceId,
      parentFolderId: currentFolderId,
      scopeType,
      projectId,
      propertyId,
      collectionId,
      name: newFolderName.trim(),
    });
    setCreating(false);
    if (res.status === "error" || !res.data) {
      setFeedback({
        kind: "error",
        text: res.message ?? "Unable to create folder.",
      });
      return;
    }
    const created = res.data;
    setFolderOverrides((prev) => ({
      ...prev,
      upserted: { ...prev.upserted, [created.id]: created },
    }));
    setNewFolderName("");
    setCreateOpen(false);
    router.refresh();
  }

  async function handleSeedStarters() {
    setSeeding(true);
    setFeedback(null);
    const res = await seedStarterFoldersAction({
      workspaceId,
      scopeType,
      projectId,
      propertyId,
      collectionId,
      parentFolderId: currentFolderId,
    });
    setSeeding(false);
    if (res.status === "error") {
      setFeedback({
        kind: "error",
        text: res.message ?? "Unable to add starter folders.",
      });
      return;
    }
    if (res.data && res.data.length > 0) {
      const added = res.data;
      setFolderOverrides((prev) => {
        const nextUpserted = { ...prev.upserted };
        for (const f of added) nextUpserted[f.id] = f;
        return { ...prev, upserted: nextUpserted };
      });
    }
    router.refresh();
  }

  async function handleRenameFolder(e: React.FormEvent) {
    e.preventDefault();
    if (!renameTarget || !renameValue.trim()) return;
    setRenaming(true);
    setFeedback(null);
    const res = await renameDocumentFolderAction({
      workspaceId,
      folderId: renameTarget.id,
      name: renameValue.trim(),
    });
    setRenaming(false);
    if (res.status === "error" || !res.data) {
      setFeedback({
        kind: "error",
        text: res.message ?? "Unable to rename folder.",
      });
      return;
    }
    const updated = res.data;
    setFolderOverrides((prev) => ({
      ...prev,
      upserted: { ...prev.upserted, [updated.id]: updated },
    }));
    setRenameTarget(null);
    router.refresh();
  }

  async function handleMoveFolder(e: React.FormEvent) {
    e.preventDefault();
    if (!moveFolderTarget) return;
    setMovingFolder(true);
    setFeedback(null);
    const targetParentId = moveFolderDestId || null;
    const res = await moveDocumentFolderAction({
      workspaceId,
      folderId: moveFolderTarget.id,
      targetParentId,
    });
    setMovingFolder(false);
    if (res.status === "error" || !res.data) {
      setFeedback({
        kind: "error",
        text: res.message ?? "Unable to move folder.",
      });
      return;
    }
    const moved = res.data;
    setFolderOverrides((prev) => ({
      ...prev,
      upserted: { ...prev.upserted, [moved.id]: moved },
    }));
    setMoveFolderTarget(null);
    router.refresh();
  }

  function getParentLocationLabel(folder: DocumentFolderRecord): string {
    const chain = [
      ...breadcrumbPrefix.map((b) => b.label),
      rootLabel,
      ...getFolderBreadcrumbs(scopedFolders, folder.parentFolderId).map(
        (b) => b.name,
      ),
    ];
    return chain.join(" › ");
  }

  async function handleConfirmSoftDeleteFolder() {
    if (!deleteFolderTarget) return;
    setDeletingFolder(true);
    setFeedback(null);
    const res = await softDeleteDocumentFolderAction({
      workspaceId,
      folderId: deleteFolderTarget.id,
    });
    setDeletingFolder(false);
    if (res.status === "error") {
      setFeedback({
        kind: "error",
        text: res.message ?? "Unable to move folder to Recycle Bin.",
      });
      return;
    }
    const recycledIds =
      res.data?.folderIds ??
      collectDescendantFolderIds(scopedFolders, deleteFolderTarget.id);
    setFolderOverrides((prev) => {
      const nextDeleted = { ...prev.deletedIds };
      for (const fid of recycledIds) nextDeleted[fid] = true;
      return { ...prev, deletedIds: nextDeleted };
    });
    if (currentFolderId && recycledIds.includes(currentFolderId)) {
      setCurrentFolderId(deleteFolderTarget.parentFolderId ?? null);
    }
    setFeedback({
      kind: "success",
      text: `"${deleteFolderTarget.name}" moved to Recycle Bin.`,
    });
    setDeleteFolderTarget(null);
    router.refresh();
  }

  async function handleMoveFile(e: React.FormEvent) {
    e.preventDefault();
    if (!moveFileTarget) return;
    setMovingFile(true);
    setFeedback(null);
    const targetFolderId = moveFileDestId || null;
    const res = await moveDocumentToFolderAction({
      workspaceId,
      documentId: moveFileTarget.id,
      targetFolderId,
    });
    setMovingFile(false);
    if (res.status === "error") {
      setFeedback({
        kind: "error",
        text: res.message ?? "Unable to move file.",
      });
      return;
    }
    setDocFolderOverrides((prev) => ({
      ...prev,
      [moveFileTarget.id]: targetFolderId,
    }));
    setMoveFileTarget(null);
    router.refresh();
  }

  async function handleRenameFile(e: React.FormEvent) {
    e.preventDefault();
    if (!renameFileTarget || renameFileValue.trim().length < 2) return;
    setRenamingFile(true);
    setFeedback(null);
    const nextTitle = renameFileValue.trim();
    const res = await updateDocumentMetadataAction({
      documentId: renameFileTarget.id,
      workspaceId: renameFileTarget.workspaceId,
      title: nextTitle,
      category: renameFileTarget.category,
      customCategoryId: renameFileTarget.customCategoryId ?? undefined,
      personId: renameFileTarget.personId ?? undefined,
      transactionId: renameFileTarget.transactionId ?? undefined,
      projectId: renameFileTarget.projectId ?? undefined,
    });
    setRenamingFile(false);
    if (res.status === "error") {
      setFeedback({
        kind: "error",
        text: res.message ?? "Unable to rename document.",
      });
      return;
    }
    setDocTitleOverrides((prev) => ({
      ...prev,
      [renameFileTarget.id]: nextTitle,
    }));
    setRenameFileTarget(null);
    router.refresh();
  }

  async function handleSoftDeleteFile() {
    if (!deleteFileTarget) return;
    setDeletingFile(true);
    setFeedback(null);
    const res = await deleteTransactionDocumentAction(
      deleteFileTarget.id,
      deleteFileTarget.workspaceId,
    );
    setDeletingFile(false);
    if (res.status === "error") {
      setFeedback({
        kind: "error",
        text: res.message ?? "Unable to move document to Recycle Bin.",
      });
      return;
    }
    setDeletedDocIds((prev) => ({ ...prev, [deleteFileTarget.id]: true }));
    setFeedback({
      kind: "success",
      text: `"${deleteFileTarget.title || deleteFileTarget.fileName}" moved to Recycle Bin.`,
    });
    setDeleteFileTarget(null);
    router.refresh();
  }

  async function handleUploadFiles(e: React.FormEvent) {
    e.preventDefault();
    if (uploadFiles.length === 0) return;
    setUploading(true);
    setFeedback(null);
    let successCount = 0;
    const errors: string[] = [];
    const succeededFiles = new Set<File>();

    const mappedDocSection =
      scopeType === "payment_proof"
        ? "financial_proof"
        : scopeType === "other"
          ? "unsorted"
          : scopeType === "personal" ||
              scopeType === "company" ||
              scopeType === "project" ||
              scopeType === "property"
            ? scopeType
            : null;

    for (const file of uploadFiles) {
      const res = await uploadDocumentToR2Client({
        file,
        workspaceId,
        category:
          scopeType === "payment_proof"
            ? "payment_proofs"
            : scopeType === "audio"
              ? "audio_notes"
              : uploadCategory,
        title: file.name.replace(/\.[^/.]+$/, ""),
        projectId,
        propertyId,
        folderId: currentFolderId,
        collectionId,
        docSection: mappedDocSection,
        isPersonalVault: scopeType === "personal",
      });
      if (res.ok && res.documentId) {
        successCount += 1;
        succeededFiles.add(file);
        const resolvedTitle = file.name.replace(/\.[^/.]+$/, "") || file.name;
        onDocumentUploaded?.({
          id: res.documentId,
          workspaceId,
          workspaceName: rootLabel,
          title: resolvedTitle,
          fileName: res.fileName || file.name,
          r2ObjectKey: res.objectKey ?? "",
          storageObjectKey: res.objectKey ?? "",
          mimeType: res.mimeType || file.type || "application/octet-stream",
          fileSizeBytes: file.size,
          category:
            scopeType === "payment_proof"
              ? "payment_proofs"
              : scopeType === "audio"
                ? "audio_notes"
                : uploadCategory,
          folderId: currentFolderId,
          collectionId: collectionId ?? null,
          docSection: mappedDocSection,
          isPersonalVault: scopeType === "personal",
          personId: null,
          personName: null,
          leadId: null,
          projectId: projectId ?? null,
          propertyId: propertyId ?? null,
          transactionId: null,
          createdAt: new Date().toISOString(),
        });
      } else {
        errors.push(`${file.name}: ${res.error}`);
      }
    }

    setUploading(false);
    if (successCount > 0) {
      invalidateModulesForDomain("document");
      router.refresh();
    }
    if (errors.length > 0) {
      setUploadFiles((prev) => prev.filter((f) => !succeededFiles.has(f)));
      setFeedback({
        kind: "error",
        text:
          successCount > 0
            ? `Uploaded ${successCount}, failed ${errors.length}: ${errors.join(" · ")}`
            : errors.join(" · "),
      });
    } else if (successCount > 0) {
      setFeedback({
        kind: "success",
        text: `Uploaded ${successCount} file${successCount === 1 ? "" : "s"}.`,
      });
      setUploadOpen(false);
      setUploadFiles([]);
    }
  }

  const starterNames = STARTER_FOLDERS_BY_SCOPE[scopeType] ?? [];

  return (
    <div className="space-y-4">
      <DocumentBreadcrumbNav
        onBack={
          onBackToParent || currentFolderId || inVirtualProjects
            ? handleBack
            : undefined
        }
        segments={[
          ...breadcrumbPrefix.map((item) => ({
            label: item.label,
            onClick: item.onClick,
          })),
          {
            label: rootLabel,
            onClick:
              currentFolderId || inVirtualProjects
                ? () => {
                    setCurrentFolderId(null);
                    setInVirtualProjects(false);
                  }
                : undefined,
          },
          ...(inVirtualProjects ? [{ label: "Projects" }] : []),
          ...breadcrumbs.map((crumb, idx) => ({
            label: crumb.name,
            onClick:
              idx < breadcrumbs.length - 1
                ? () => setCurrentFolderId(crumb.id)
                : undefined,
          })),
        ]}
        actions={
          !inVirtualProjects ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setCreateOpen(true)}
              >
                <FolderPlus className="h-3.5 w-3.5" />
                New Folder
              </Button>
              {r2Configured && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setUploadOpen(true)}
                >
                  <UploadCloud className="h-3.5 w-3.5" />
                  Upload Here
                </Button>
              )}
            </>
          ) : undefined
        }
      />

      {/* Toolbar: Folder Search + Optional Filters + Grid/List Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <div className="relative w-full sm:max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-[var(--muted-foreground)]" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter this folder..."
              className="h-8 pl-8 text-xs"
            />
          </div>
          {extraToolbarFilters}
        </div>
        <div className="flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5">
          <button
            type="button"
            onClick={() => setViewMode("grid")}
            aria-label="Grid view"
            className={cn(
              "rounded-md p-1.5 cursor-pointer",
              viewMode === "grid"
                ? "bg-[var(--surface-subtle)] text-[var(--foreground)]"
                : "text-[var(--muted-foreground)]",
            )}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setViewMode("list")}
            aria-label="List view"
            className={cn(
              "rounded-md p-1.5 cursor-pointer",
              viewMode === "list"
                ? "bg-[var(--surface-subtle)] text-[var(--foreground)]"
                : "text-[var(--muted-foreground)]",
            )}
          >
            <List className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={cn(
            "rounded-xl border px-3 py-2 text-xs",
            feedback.kind === "error"
              ? "border-[var(--money-out-border)] bg-[var(--money-out-bg)] text-[var(--money-out-text)]"
              : "border-[var(--money-in-border)] bg-[var(--money-in-bg)] text-[var(--money-in-text)]",
          )}
        >
          {feedback.text}
        </div>
      )}

      {/* Virtual Projects View inside a Company */}
      {inVirtualProjects && virtualProjectsFolder ? (
        <div className="space-y-3">
          {virtualProjectsFolder.onNewProject && (
            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                onClick={virtualProjectsFolder.onNewProject}
              >
                <FolderPlus className="h-3.5 w-3.5" />+ New Project
              </Button>
            </div>
          )}
          {virtualProjectsFolder.projects.length === 0 ? (
            <Card className="p-6 text-center text-xs text-[var(--muted-foreground)]">
              No projects found in this company yet.
            </Card>
          ) : (
            <div
              className={cn(
                viewMode === "grid"
                  ? "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
                  : "space-y-2",
              )}
            >
              {virtualProjectsFolder.projects
                .filter((p) => !q || p.name.toLowerCase().includes(q))
                .map((proj) => (
                  <button
                    key={proj.id}
                    type="button"
                    onClick={() => virtualProjectsFolder.onOpenProject(proj.id)}
                    className="group text-left cursor-pointer"
                  >
                    <Card className="flex items-center justify-between gap-3 border-[var(--border)] bg-[var(--surface)] p-3.5 transition-all hover:border-[var(--border-strong)] hover:shadow-sm">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--net-bg)] text-[var(--net-accent)]">
                          <FolderKanban className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="truncate text-sm font-semibold text-[var(--foreground)] group-hover:underline">
                            {proj.name}
                          </div>
                          <div className="text-[11px] capitalize text-[var(--muted-foreground)]">
                            {proj.status.replace(/_/g, " ")}
                          </div>
                        </div>
                      </div>
                      <ChevronRight className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
                    </Card>
                  </button>
                ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {/* Optional starter folder suggestion when root has no folders yet */}
          {!currentFolderId && scopedFolders.length === 0 && starterNames.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)]/50 px-3.5 py-2.5 text-xs">
              <span className="text-[var(--muted-foreground)]">
                Suggested folders: {starterNames.join(", ")}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleSeedStarters}
                disabled={seeding}
                className="h-7 text-xs"
              >
                {seeding ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Sparkles className="h-3 w-3" />
                )}
                Add Starter Folders
              </Button>
            </div>
          )}

          {/* Folders Section (Virtual Projects Folder + Persisted Nested Folders) */}
          {(virtualProjectsFolder && !currentFolderId) || childFolders.length > 0 ? (
            <div
              className={cn(
                viewMode === "grid"
                  ? "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
                  : "space-y-2",
              )}
            >
              {virtualProjectsFolder && !currentFolderId && (
                <button
                  type="button"
                  onClick={() => setInVirtualProjects(true)}
                  className="group text-left cursor-pointer"
                >
                  <Card className="flex items-center justify-between gap-3 border-[var(--border)] bg-[var(--surface)] p-3.5 transition-all hover:border-[var(--net-border)] hover:shadow-sm">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--net-bg)] text-[var(--net-accent)]">
                        <FolderKanban className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-[var(--foreground)] group-hover:underline">
                          Projects
                        </div>
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          {virtualProjectsFolder.projects.length} project
                          {virtualProjectsFolder.projects.length === 1 ? "" : "s"}
                        </div>
                      </div>
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
                  </Card>
                </button>
              )}

              {childFolders.map((folder) => {
                const stats = getFolderStats(folder.id);
                return (
                  <Card
                    key={folder.id}
                    className="flex items-center justify-between gap-2 border-[var(--border)] bg-[var(--surface)] p-3.5 transition-all hover:border-[var(--border-strong)]"
                  >
                    <button
                      type="button"
                      onClick={() => setCurrentFolderId(folder.id)}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left cursor-pointer group"
                    >
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--surface-subtle)] text-[var(--foreground)]">
                        <Folder className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-[var(--foreground)] group-hover:underline">
                          {folder.name}
                        </div>
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          {stats.subCount} folder{stats.subCount === 1 ? "" : "s"} ·{" "}
                          {stats.fileCount} file{stats.fileCount === 1 ? "" : "s"}
                        </div>
                      </div>
                    </button>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        title="Rename folder"
                        onClick={() => {
                          setRenameTarget(folder);
                          setRenameValue(folder.name);
                        }}
                        className="rounded-md p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)] hover:text-[var(--foreground)] cursor-pointer"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        title="Move folder"
                        onClick={() => {
                          setMoveFolderTarget(folder);
                          setMoveFolderDestId(folder.parentFolderId ?? "");
                        }}
                        className="rounded-md p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)] hover:text-[var(--foreground)] cursor-pointer"
                      >
                        <FolderInput className="h-3.5 w-3.5" />
                      </button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            aria-label={`More actions for folder ${folder.name}`}
                            className="rounded-md p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)] hover:text-[var(--foreground)] cursor-pointer"
                          >
                            <MoreHorizontal className="h-3.5 w-3.5" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-48 text-xs">
                          <DropdownMenuItem
                            onClick={() => setCurrentFolderId(folder.id)}
                            className="flex items-center gap-2 cursor-pointer"
                          >
                            <FolderOpen className="h-3.5 w-3.5" />
                            Open
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() => {
                              setRenameTarget(folder);
                              setRenameValue(folder.name);
                            }}
                            className="flex items-center gap-2 cursor-pointer"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                            Rename
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() => {
                              setMoveFolderTarget(folder);
                              setMoveFolderDestId(folder.parentFolderId ?? "");
                            }}
                            className="flex items-center gap-2 cursor-pointer"
                          >
                            <FolderInput className="h-3.5 w-3.5" />
                            Move
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() => setFolderDetailsTarget(folder)}
                            className="flex items-center gap-2 cursor-pointer"
                          >
                            <Info className="h-3.5 w-3.5" />
                            View Details
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            onClick={() => setDeleteFolderTarget(folder)}
                            className="flex items-center gap-2 text-[var(--money-out-text)] focus:text-[var(--money-out-text)] cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Move to Recycle Bin
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </Card>
                );
              })}
            </div>
          ) : null}

          {/* Files Section */}
          {currentFiles.length === 0 ? (
            childFolders.length === 0 && !virtualProjectsFolder ? (
              <Card className="p-8 text-center text-xs text-[var(--muted-foreground)]">
                This folder is empty. Create a subfolder or upload files here.
              </Card>
            ) : null
          ) : (
            <div
              className={cn(
                viewMode === "grid"
                  ? "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
                  : "space-y-2",
              )}
            >
              {currentFiles.map((doc) => (
                <Card
                  key={doc.id}
                  className="flex flex-col justify-between gap-2.5 border-[var(--border)] bg-[var(--surface)] p-3.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-start gap-2.5">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-subtle)] text-[var(--foreground)]">
                        <FileText className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-[var(--foreground)]">
                          {doc.title || doc.fileName}
                        </div>
                        <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                          {formatBytes(doc.fileSizeBytes)} · {formatDate(doc.createdAt)}
                        </div>
                      </div>
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          aria-label={`More actions for ${doc.title || doc.fileName}`}
                          className="rounded-md p-1 text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)] hover:text-[var(--foreground)] cursor-pointer"
                        >
                          <MoreHorizontal className="h-4 w-4" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-44 text-xs">
                        <DropdownMenuItem asChild>
                          <a
                            href={`/api/documents/${doc.id}/content`}
                            target="_blank"
                            rel="noreferrer"
                            onClick={() =>
                              void touchDocumentAccessedAction(doc.id, doc.workspaceId)
                            }
                            className="flex items-center gap-2 cursor-pointer"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            Open
                          </a>
                        </DropdownMenuItem>
                        <DropdownMenuItem asChild>
                          <a
                            href={`/api/documents/${doc.id}/content?download=1`}
                            className="flex items-center gap-2 cursor-pointer"
                          >
                            <Download className="h-3.5 w-3.5" />
                            Download
                          </a>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => {
                            setRenameFileTarget(doc);
                            setRenameFileValue(doc.title || doc.fileName);
                          }}
                          className="flex items-center gap-2 cursor-pointer"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          Rename
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => {
                            setMoveFileTarget(doc);
                            setMoveFileDestId(doc.folderId ?? "");
                          }}
                          className="flex items-center gap-2 cursor-pointer"
                        >
                          <FolderInput className="h-3.5 w-3.5" />
                          Move
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          onClick={() => setDeleteFileTarget(doc)}
                          className="flex items-center gap-2 text-[var(--money-out-text)] focus:text-[var(--money-out-text)] cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>

                  {(doc.leadId || doc.transactionId) && (
                    <div className="flex flex-wrap gap-1.5">
                      {doc.leadId && (
                        <Link href={`/leads/${doc.leadId}`}>
                          <Badge variant="info" className="text-[10px]">
                            Lead: {doc.leadName || "Open Lead"}
                          </Badge>
                        </Link>
                      )}
                      {doc.transactionId && (
                        <Link href={`/money/${doc.transactionId}`}>
                          <Badge variant="positive" className="text-[10px]">
                            Transaction
                          </Badge>
                        </Link>
                      )}
                    </div>
                  )}

                  <div className="flex items-center justify-between border-t border-[var(--border)] pt-2 text-[11px]">
                    <div className="flex items-center gap-2">
                      <a
                        href={`/api/documents/${doc.id}/content`}
                        target="_blank"
                        rel="noreferrer"
                        onClick={() =>
                          void touchDocumentAccessedAction(doc.id, doc.workspaceId)
                        }
                        className="inline-flex items-center gap-1 font-medium text-[var(--foreground)] hover:underline"
                      >
                        <Eye className="h-3 w-3" />
                        Open
                      </a>
                      <a
                        href={`/api/documents/${doc.id}/content?download=1`}
                        className="inline-flex items-center gap-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                      >
                        <Download className="h-3 w-3" />
                        Download
                      </a>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setMoveFileTarget(doc);
                        setMoveFileDestId(doc.folderId ?? "");
                      }}
                      className="inline-flex items-center gap-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
                    >
                      <FolderInput className="h-3 w-3" />
                      Move
                    </button>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Create Folder Modal */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>New Folder</DialogTitle>
            <DialogDescription>
              Create a folder inside{" "}
              {breadcrumbs.length > 0
                ? breadcrumbs[breadcrumbs.length - 1].name
                : rootLabel}
              .
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateFolder} className="space-y-3 text-xs">
            <Input
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              placeholder="Folder name"
              autoFocus
              required
            />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCreateOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={creating}>
                {creating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Create Folder
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Rename Folder Modal */}
      <Dialog
        open={Boolean(renameTarget)}
        onOpenChange={(open) => !open && setRenameTarget(null)}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Rename Folder</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleRenameFolder} className="space-y-3 text-xs">
            <Input
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              required
              autoFocus
            />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setRenameTarget(null)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={renaming}>
                {renaming && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Save Name
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Move Folder Modal */}
      <Dialog
        open={Boolean(moveFolderTarget)}
        onOpenChange={(open) => !open && setMoveFolderTarget(null)}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Move Folder</DialogTitle>
            <DialogDescription>
              Select a destination parent folder within {rootLabel}.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleMoveFolder} className="space-y-3 text-xs">
            <select
              value={moveFolderDestId}
              onChange={(e) => setMoveFolderDestId(e.target.value)}
              className={SELECT_CONTROL_CLASS}
            >
              <option value="">Root ({rootLabel})</option>
              {moveFolderTarget &&
                scopedFolders
                  .filter(
                    (f) =>
                      !wouldCreateFolderCycle(
                        scopedFolders,
                        moveFolderTarget.id,
                        f.id,
                      ),
                  )
                  .map((f) => (
                    <option key={f.id} value={f.id}>
                      {getFolderBreadcrumbs(scopedFolders, f.id)
                        .map((b) => b.name)
                        .join(" / ")}
                    </option>
                  ))}
            </select>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setMoveFolderTarget(null)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={movingFolder}>
                {movingFolder && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                Move Folder
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Move File Modal */}
      <Dialog
        open={Boolean(moveFileTarget)}
        onOpenChange={(open) => !open && setMoveFileTarget(null)}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Move File</DialogTitle>
            <DialogDescription>
              Choose a destination folder inside {rootLabel}.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleMoveFile} className="space-y-3 text-xs">
            <select
              value={moveFileDestId}
              onChange={(e) => setMoveFileDestId(e.target.value)}
              className={SELECT_CONTROL_CLASS}
            >
              <option value="">Root ({rootLabel})</option>
              {scopedFolders.map((f) => (
                <option key={f.id} value={f.id}>
                  {getFolderBreadcrumbs(scopedFolders, f.id)
                    .map((b) => b.name)
                    .join(" / ")}
                </option>
              ))}
            </select>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setMoveFileTarget(null)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={movingFile}>
                {movingFile && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                Move File
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Upload Files Here Modal */}
      <Dialog open={uploadOpen} onOpenChange={setUploadOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Upload Files</DialogTitle>
            <DialogDescription>
              Files will be saved into{" "}
              {breadcrumbs.length > 0
                ? breadcrumbs[breadcrumbs.length - 1].name
                : rootLabel}
              .
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleUploadFiles} className="space-y-3 text-xs">
            <div className="space-y-1.5">
              <label className="font-medium text-[var(--foreground)]">
                Document Type
              </label>
              <select
                value={uploadCategory}
                onChange={(e) =>
                  setUploadCategory(e.target.value as DocumentCategory)
                }
                className={SELECT_CONTROL_CLASS}
              >
                <option value="other">General Document</option>
                <option value="property_documents">Property Document</option>
                <option value="agreements">Agreement</option>
                <option value="contracts">Contract / KYC</option>
                <option value="payment_proofs">Payment Proof</option>
                <option value="invoices">Invoice</option>
                <option value="bills">Bill</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="font-medium text-[var(--foreground)]">
                Files *
              </label>
              <Input
                type="file"
                multiple
                onChange={(e) =>
                  setUploadFiles(Array.from(e.target.files ?? []))
                }
                required
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setUploadOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={uploading || uploadFiles.length === 0}
              >
                {uploading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Upload ({uploadFiles.length})
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Rename File Modal */}
      <Dialog
        open={Boolean(renameFileTarget)}
        onOpenChange={(open) => !open && setRenameFileTarget(null)}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Rename Document</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleRenameFile} className="space-y-3 text-xs">
            <Input
              value={renameFileValue}
              onChange={(e) => setRenameFileValue(e.target.value)}
              placeholder="Document name"
              minLength={2}
              required
              autoFocus
            />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setRenameFileTarget(null)}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={renamingFile}>
                {renamingFile && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                Save Name
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Soft Delete Confirmation Modal (Move to Recycle Bin) */}
      <Dialog
        open={Boolean(deleteFileTarget)}
        onOpenChange={(open) => !open && setDeleteFileTarget(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Move to Recycle Bin?</DialogTitle>
            <DialogDescription>
              You can restore this document later from the Recycle Bin or
              permanently delete it there. Linked Money transactions and Leads
              will not be deleted.
            </DialogDescription>
          </DialogHeader>
          {deleteFileTarget && (
            <div className="space-y-3 text-xs">
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3 space-y-1">
                <div className="font-semibold text-[var(--foreground)]">
                  {deleteFileTarget.title || deleteFileTarget.fileName}
                </div>
                <div className="text-[11px] text-[var(--muted-foreground)]">
                  Type: {deleteFileTarget.mimeType} · Size:{" "}
                  {formatBytes(deleteFileTarget.fileSizeBytes)}
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setDeleteFileTarget(null)}
                  disabled={deletingFile}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void handleSoftDeleteFile()}
                  disabled={deletingFile}
                  className="bg-[var(--money-out-accent)] text-white hover:opacity-90"
                >
                  {deletingFile && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  Move to Recycle Bin
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Folder Details Modal */}
      <Dialog
        open={Boolean(folderDetailsTarget)}
        onOpenChange={(open) => !open && setFolderDetailsTarget(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Folder Details</DialogTitle>
          </DialogHeader>
          {folderDetailsTarget && (() => {
            const hStats = getFolderHierarchyStats(
              scopedFolders,
              documents,
              folderDetailsTarget.id,
            );
            return (
              <div className="space-y-2.5 text-xs">
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3 space-y-1.5">
                  <div>
                    <span className="text-[var(--muted-foreground)]">Name: </span>
                    <span className="font-semibold text-[var(--foreground)]">
                      {folderDetailsTarget.name}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--muted-foreground)]">
                      Parent Location:{" "}
                    </span>
                    <span className="font-medium text-[var(--foreground)]">
                      {getParentLocationLabel(folderDetailsTarget)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--muted-foreground)]">
                      Contents:{" "}
                    </span>
                    <span className="font-medium text-[var(--foreground)]">
                      {hStats.nestedFolderCount} nested folder
                      {hStats.nestedFolderCount === 1 ? "" : "s"} ·{" "}
                      {hStats.containedFileCount} file
                      {hStats.containedFileCount === 1 ? "" : "s"}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--muted-foreground)]">
                      Created:{" "}
                    </span>
                    <span>{formatDate(folderDetailsTarget.createdAt)}</span>
                  </div>
                </div>
                <div className="flex justify-end">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setFolderDetailsTarget(null)}
                  >
                    Close
                  </Button>
                </div>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* Folder Soft-Delete Confirmation Modal (Move to Recycle Bin) */}
      <Dialog
        open={Boolean(deleteFolderTarget)}
        onOpenChange={(open) => !open && setDeleteFolderTarget(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Move Folder to Recycle Bin?</DialogTitle>
            <DialogDescription>
              This will move the entire folder hierarchy (including all nested
              subfolders and files inside it) to the Recycle Bin. You can restore
              the full hierarchy later. Linked Money transactions and Leads are
              never deleted.
            </DialogDescription>
          </DialogHeader>
          {deleteFolderTarget && (() => {
            const hStats = getFolderHierarchyStats(
              scopedFolders,
              documents,
              deleteFolderTarget.id,
            );
            return (
              <div className="space-y-3 text-xs">
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3 space-y-1">
                  <div className="font-semibold text-[var(--foreground)]">
                    {deleteFolderTarget.name}
                  </div>
                  <div className="text-[11px] text-[var(--muted-foreground)]">
                    Parent: {getParentLocationLabel(deleteFolderTarget)}
                  </div>
                  <div className="text-[11px] text-[var(--muted-foreground)]">
                    Contains {hStats.containedFileCount} file
                    {hStats.containedFileCount === 1 ? "" : "s"} and{" "}
                    {hStats.nestedFolderCount} nested folder
                    {hStats.nestedFolderCount === 1 ? "" : "s"}
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setDeleteFolderTarget(null)}
                    disabled={deletingFolder}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void handleConfirmSoftDeleteFolder()}
                    disabled={deletingFolder}
                    className="bg-[var(--money-out-accent)] text-white hover:opacity-90"
                  >
                    {deletingFolder && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    Move to Recycle Bin
                  </Button>
                </div>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>
    </div>
  );
}
