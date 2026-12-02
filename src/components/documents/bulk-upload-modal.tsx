"use client";

import * as React from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Building2,
  CheckCircle2,
  Download,
  Eye,
  FileAudio,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  FolderPlus,
  Landmark,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Share2,
  Trash2,
  UploadCloud,
  User,
  X,
} from "lucide-react";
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
  deriveDefaultTitleFromFileName,
  runWithConcurrency,
  summarizeBulkQueue,
  validateBulkQueueFile,
  type BulkUploadQueueItem,
} from "@/lib/documents/bulk-upload-utils";
import {
  shareFileWithSystemSheet,
  triggerBrowserFileDownload,
} from "@/lib/documents/share-utils";
import {
  R2_MAX_FILE_BYTES,
  R2_MAX_FILE_MB,
} from "@/lib/r2/storage-validation";
import { uploadDocumentToR2Client } from "@/lib/r2/upload-proof-client";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import { DOCUMENT_CATEGORIES } from "@/lib/validation/business-constants";
import type {
  DocumentCategory,
  DocumentMetadataRecord,
  Workspace,
  WorkspaceDocumentCategory,
} from "@/types/workspace";

export type UploadDestinationKind = "personal" | "company" | "property";
export type UploadBatchMode = "one_document" | "separate_documents";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isPreviewableImageMime(mimeType: string): boolean {
  const m = mimeType.toLowerCase();
  return (
    m === "image/jpeg" ||
    m === "image/jpg" ||
    m === "image/png" ||
    m === "image/webp"
  );
}

function isPdfMime(mimeType: string, fileName: string): boolean {
  return (
    mimeType.toLowerCase() === "application/pdf" ||
    fileName.toLowerCase().endsWith(".pdf")
  );
}

function isImageMime(mimeType: string, fileName: string): boolean {
  const m = mimeType.toLowerCase();
  return (
    m.startsWith("image/") ||
    /\.(jpe?g|png|webp|heic)$/i.test(fileName)
  );
}

function getShortTypeLabel(mimeType: string, fileName: string): string {
  const m = mimeType.toLowerCase();
  if (isPdfMime(m, fileName)) return "PDF";
  if (m.startsWith("image/")) {
    return m.replace("image/", "").toUpperCase();
  }
  if (m.startsWith("audio/")) return "AUDIO";
  if (fileName.toLowerCase().endsWith(".csv")) return "CSV";
  return "FILE";
}

export function BulkUploadModal({
  open,
  onClose,
  r2Configured,
  personalWorkspaces,
  companyWorkspaces,
  defaultPersonalId,
  initialDestKind,
  initialWorkspaceId,
  initialCategory,
  categoriesMap,
  onOpenCreateFolder,
  onBatchComplete,
}: {
  open: boolean;
  onClose: () => void;
  r2Configured: boolean;
  personalWorkspaces: Workspace[];
  companyWorkspaces: Workspace[];
  defaultPersonalId: string;
  initialDestKind: UploadDestinationKind;
  initialWorkspaceId: string;
  initialCategory: string;
  categoriesMap: Record<string, WorkspaceDocumentCategory[]>;
  onOpenCreateFolder: (workspaceId: string) => void;
  onBatchComplete: (
    uploadedDocs: DocumentMetadataRecord[],
    summaryMessage: string,
  ) => void;
}) {
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const uploadInFlightRef = React.useRef(false);
  const createdUrlsRef = React.useRef<Set<string>>(new Set());

  const [uploadMode, setUploadMode] =
    React.useState<UploadBatchMode>("one_document");
  const [destKind, setDestKind] =
    React.useState<UploadDestinationKind>(initialDestKind);
  const [workspaceId, setWorkspaceId] = React.useState(initialWorkspaceId);
  const [categorySelection, setCategorySelection] =
    React.useState(initialCategory);

  // One Document mode title + options
  const [groupedTitle, setGroupedTitle] = React.useState("");
  const [imagesPerPage, setImagesPerPage] = React.useState<1 | 2>(1);
  const [convertSingleImageToPdf, setConvertSingleImageToPdf] =
    React.useState(false);

  const [queue, setQueue] = React.useState<BulkUploadQueueItem[]>([]);
  const [isDragging, setIsDragging] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [progressLabel, setProgressLabel] = React.useState("");
  const [batchMessage, setBatchMessage] = React.useState<string | null>(null);
  const [batchError, setBatchError] = React.useState<string | null>(null);

  // Cached prepared artifact for One Document mode (reused on preview & retry)
  const [groupedPrepared, setGroupedPrepared] = React.useState<{
    file: File;
    objectUrl: string;
    pageCount: number;
    isPdf: boolean;
    uploadedDocId?: string;
    duplicateOfExisting?: boolean;
  } | null>(null);
  const [groupedPreviewOpen, setGroupedPreviewOpen] = React.useState(false);

  React.useEffect(() => {
    const urls = createdUrlsRef.current;
    return () => {
      for (const url of urls) {
        URL.revokeObjectURL(url);
      }
      urls.clear();
    };
  }, []);

  function trackUrl(url: string) {
    createdUrlsRef.current.add(url);
  }

  function revokeUrl(url?: string) {
    if (!url) return;
    URL.revokeObjectURL(url);
    createdUrlsRef.current.delete(url);
  }

  function clearGroupedPrepared() {
    setGroupedPreviewOpen(false);
    setGroupedPrepared((prev) => {
      if (prev?.objectUrl) revokeUrl(prev.objectUrl);
      return null;
    });
  }

  function handleSafeClose() {
    if (uploading) return;
    for (const item of queue) {
      revokeUrl(item.previewUrl);
    }
    clearGroupedPrepared();
    setQueue([]);
    setBatchMessage(null);
    setBatchError(null);
    onClose();
  }

  function addFilesToQueue(fileList: FileList | File[]) {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    setBatchMessage(null);
    setBatchError(null);
    clearGroupedPrepared();

    const newItems: BulkUploadQueueItem[] = incoming.map((file, idx) => {
      const validation = validateBulkQueueFile({
        name: file.name,
        type: file.type,
        size: file.size,
      });
      const mime = validation.ok
        ? validation.mimeType
        : file.type || "application/octet-stream";
      const previewUrl =
        validation.ok && isPreviewableImageMime(mime)
          ? URL.createObjectURL(file)
          : undefined;
      if (previewUrl) trackUrl(previewUrl);

      return {
        localId: `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        title: deriveDefaultTitleFromFileName(file.name),
        fileName: validation.ok ? validation.sanitizedFileName : file.name,
        mimeType: mime,
        fileSizeBytes: file.size,
        status: validation.ok ? "queued" : "invalid",
        error: validation.ok ? undefined : validation.error,
        previewUrl,
      };
    });

    setQueue((prev) => [...prev, ...newItems]);
  }

  function removeQueueItem(localId: string) {
    clearGroupedPrepared();
    setQueue((prev) => {
      const target = prev.find((i) => i.localId === localId);
      revokeUrl(target?.previewUrl);
      return prev.filter((i) => i.localId !== localId);
    });
  }

  function moveQueueItem(index: number, delta: -1 | 1) {
    clearGroupedPrepared();
    setQueue((prev) => {
      const nextIdx = index + delta;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, moved);
      return copy;
    });
  }

  function updateItemTitle(localId: string, newTitle: string) {
    setQueue((prev) =>
      prev.map((item) =>
        item.localId === localId ? { ...item, title: newTitle } : item,
      ),
    );
  }

  const customCategories = (categoriesMap[workspaceId] ?? []).filter(
    (c) => !c.archived,
  );

  const selectedFolderLabel = React.useMemo(() => {
    if (categorySelection.startsWith("custom:")) {
      const id = categorySelection.slice(7);
      return customCategories.find((c) => c.id === id)?.name ?? "Custom Folder";
    }
    return categorySelection.replaceAll("_", " ");
  }, [categorySelection, customCategories]);

  const destinationSummary = React.useMemo(() => {
    const isPers = personalWorkspaces.some((w) => w.id === workspaceId);
    const wsLabel = isPers
      ? "My Personal (General)"
      : companyWorkspaces.find((c) => c.id === workspaceId)?.name ?? "Company";
    if (destKind === "property") {
      return `Property Documents (${wsLabel}) → ${selectedFolderLabel}`;
    }
    return `${wsLabel} → ${selectedFolderLabel}`;
  }, [
    destKind,
    workspaceId,
    personalWorkspaces,
    companyWorkspaces,
    selectedFolderLabel,
  ]);

  const stats = React.useMemo(() => summarizeBulkQueue(queue), [queue]);
  const validQueueItems = React.useMemo(
    () => queue.filter((q) => q.status !== "invalid"),
    [queue],
  );
  const validImageCount = React.useMemo(
    () =>
      validQueueItems.filter((q) => isImageMime(q.mimeType, q.fileName)).length,
    [validQueueItems],
  );
  const isSingleExistingPdf =
    validQueueItems.length === 1 &&
    isPdfMime(validQueueItems[0]!.mimeType, validQueueItems[0]!.fileName);
  const isSingleImage =
    validQueueItems.length === 1 &&
    isImageMime(validQueueItems[0]!.mimeType, validQueueItems[0]!.fileName);
  const willCombineToPdf =
    validQueueItems.length > 1 || (isSingleImage && convertSingleImageToPdf);

  async function prepareGroupedArtifact(imageQuality = 0.9): Promise<{
    file: File;
    objectUrl: string;
    pageCount: number;
    isPdf: boolean;
  } | null> {
    if (validQueueItems.length === 0) return null;

    if (
      groupedPrepared &&
      imageQuality >= 0.89 &&
      groupedPrepared.file.size <= R2_MAX_FILE_BYTES
    ) {
      return groupedPrepared;
    }

    const cleanTitle = groupedTitle.trim();
    if (!cleanTitle) {
      setBatchError("Enter a Document Title for this document.");
      return null;
    }

    // Single PDF -> upload directly without unnecessary reconversion
    if (isSingleExistingPdf) {
      const src = validQueueItems[0]!.file;
      const objectUrl = URL.createObjectURL(src);
      trackUrl(objectUrl);
      const prepared = { file: src, objectUrl, pageCount: 1, isPdf: true };
      clearGroupedPrepared();
      setGroupedPrepared(prepared);
      return prepared;
    }

    // Single image (unless user chose PDF conversion) -> upload original image
    if (isSingleImage && !convertSingleImageToPdf) {
      const src = validQueueItems[0]!.file;
      const objectUrl = URL.createObjectURL(src);
      trackUrl(objectUrl);
      const prepared = { file: src, objectUrl, pageCount: 1, isPdf: false };
      clearGroupedPrepared();
      setGroupedPrepared(prepared);
      return prepared;
    }

    // Multiple files (or single image with PDF conversion enabled) -> generate ONE PDF
    const { generatePdfFromInputs, sanitizePdfOutputFileName } = await import(
      "@/lib/documents/pdf-generator"
    );
    const result = await generatePdfFromInputs(
      validQueueItems.map((item) => ({
        id: item.localId,
        name: item.fileName,
        mimeType: item.mimeType,
        loadBytes: () => item.file.arrayBuffer(),
      })),
      {
        fileName: sanitizePdfOutputFileName(cleanTitle),
        pageSize: "a4",
        orientation: "portrait",
        margin: "compact",
        fitToPage: true,
        imagesPerPage: validImageCount > 1 ? imagesPerPage : 1,
        imageQuality,
      },
      (lbl) => setProgressLabel(lbl),
    );

    if (result.file.size > R2_MAX_FILE_BYTES) {
      setBatchError(
        `Combined PDF is ${formatBytes(result.file.size)}, which exceeds the ${R2_MAX_FILE_MB} MB per-file storage limit. Try "Optimize Size" or split into two documents.`,
      );
      return null;
    }

    const objectUrl = URL.createObjectURL(result.file);
    trackUrl(objectUrl);
    const prepared = {
      file: result.file,
      objectUrl,
      pageCount: result.pageCount,
      isPdf: true,
    };
    clearGroupedPrepared();
    setGroupedPrepared(prepared);
    return prepared;
  }

  async function handlePreviewGrouped() {
    if (uploading || validQueueItems.length === 0) return;
    setBatchError(null);
    setUploading(true);
    setProgressLabel("Preparing preview...");
    try {
      const prepared = await prepareGroupedArtifact(0.9);
      if (prepared) setGroupedPreviewOpen((p) => !p);
    } catch (e) {
      setBatchError(
        e instanceof Error ? e.message : "Unable to preview combined document.",
      );
    } finally {
      setUploading(false);
      setProgressLabel("");
    }
  }

  async function handleUploadOneDocument(optimizeForSize = false) {
    if (!r2Configured || uploading || uploadInFlightRef.current) return;
    if (!workspaceId) {
      setBatchError("Choose General or a company before uploading.");
      return;
    }
    const cleanTitle = groupedTitle.trim();
    if (!cleanTitle) {
      setBatchError("Enter a Document Title before uploading.");
      return;
    }
    if (validQueueItems.length === 0) {
      setBatchError(`Select at least one valid file (max ${R2_MAX_FILE_MB} MB each).`);
      return;
    }

    uploadInFlightRef.current = true;
    setUploading(true);
    setBatchError(null);
    setBatchMessage(null);

    try {
      // Reuse cached prepared File on retry so we never generate a second PDF
      const prepared =
        groupedPrepared && !optimizeForSize
          ? groupedPrepared
          : await prepareGroupedArtifact(optimizeForSize ? 0.72 : 0.9);

      if (!prepared) return;

      const isCustom = categorySelection.startsWith("custom:");
      const sysCategory: DocumentCategory = isCustom
        ? "other"
        : (categorySelection as DocumentCategory);
      const customCategoryId = isCustom ? categorySelection.slice(7) : null;
      const customCatName = customCategoryId
        ? customCategories.find((c) => c.id === customCategoryId)?.name ?? null
        : null;
      const wsName =
        personalWorkspaces.find((w) => w.id === workspaceId)?.name ??
        companyWorkspaces.find((w) => w.id === workspaceId)?.name ??
        "General";

      setProgressLabel(`Uploading "${cleanTitle}"...`);
      const res = await uploadDocumentToR2Client({
        workspaceId,
        category: sysCategory,
        customCategoryId,
        title: cleanTitle,
        file: prepared.file,
        onProgress: (lbl) => setProgressLabel(lbl),
      });

      if (!res.ok || !res.documentId) {
        setBatchError(
          res.error ??
            "Upload failed. Click Upload again to retry the exact same document without creating duplicates.",
        );
        return;
      }

      setGroupedPrepared((prev) =>
        prev
          ? {
              ...prev,
              uploadedDocId: res.documentId,
              duplicateOfExisting: Boolean(res.duplicateOfExisting),
            }
          : prev,
      );

      if (res.duplicateOfExisting) {
        setBatchMessage(
          `"${cleanTitle}" already exists with identical content in this workspace — kept the existing document.`,
        );
        onBatchComplete([], `Kept existing "${cleanTitle}" (no duplicate created).`);
        return;
      }

      const docRecord: DocumentMetadataRecord = {
        id: res.documentId,
        workspaceId,
        workspaceName: wsName,
        category: sysCategory,
        customCategoryId,
        customCategoryName: customCatName,
        title: cleanTitle,
        fileName: res.fileName ?? prepared.file.name,
        mimeType: res.mimeType ?? prepared.file.type,
        fileSizeBytes: prepared.file.size,
        r2ObjectKey: res.objectKey ?? `pending-${res.documentId}`,
        personId: null,
        personName: null,
        transactionId: null,
        transactionPurpose: null,
        projectId: null,
        projectName: null,
        createdAt: new Date().toISOString(),
      };

      const msg = `"${cleanTitle}" uploaded (${prepared.pageCount} page${prepared.pageCount === 1 ? "" : "s"}).`;
      setBatchMessage(msg);
      onBatchComplete([docRecord], msg);
    } catch (e) {
      setBatchError(
        e instanceof Error ? e.message : "Unexpected error during upload.",
      );
    } finally {
      uploadInFlightRef.current = false;
      setUploading(false);
      setProgressLabel("");
    }
  }

  async function runSeparateUploadBatch(targetLocalIds?: Set<string>) {
    if (!r2Configured || uploading || uploadInFlightRef.current) return;
    if (!workspaceId) {
      setBatchError("Choose General or a company before uploading.");
      return;
    }

    const itemsToUpload = queue.filter((item) => {
      if (targetLocalIds && !targetLocalIds.has(item.localId)) return false;
      return item.status === "queued" || item.status === "failed";
    });

    if (itemsToUpload.length === 0) {
      setBatchError("No valid queued or failed files to upload.");
      return;
    }

    const missingTitle = itemsToUpload.find((i) => !i.title.trim());
    if (missingTitle) {
      setBatchError(
        `Enter a Document Title for "${missingTitle.fileName}" before uploading.`,
      );
      return;
    }

    uploadInFlightRef.current = true;
    setUploading(true);
    setBatchError(null);
    setBatchMessage(null);

    const isCustom = categorySelection.startsWith("custom:");
    const sysCategory: DocumentCategory = isCustom
      ? "other"
      : (categorySelection as DocumentCategory);
    const customCategoryId = isCustom ? categorySelection.slice(7) : null;
    const customCatName = customCategoryId
      ? customCategories.find((c) => c.id === customCategoryId)?.name ?? null
      : null;
    const wsName =
      personalWorkspaces.find((w) => w.id === workspaceId)?.name ??
      companyWorkspaces.find((w) => w.id === workspaceId)?.name ??
      "General";

    const newlyUploadedDocs: DocumentMetadataRecord[] = [];
    let dupCount = 0;
    let failCount = 0;

    try {
      await runWithConcurrency(itemsToUpload, 3, async (item) => {
        setQueue((prev) =>
          prev.map((q) =>
            q.localId === item.localId
              ? {
                  ...q,
                  status: "uploading",
                  error: undefined,
                  progressLabel: "Uploading...",
                }
              : q,
          ),
        );

        const cleanTitle = item.title.trim();
        const res = await uploadDocumentToR2Client({
          workspaceId,
          category: sysCategory,
          customCategoryId,
          title: cleanTitle,
          file: item.file,
          onProgress: (lbl) => {
            setQueue((prev) =>
              prev.map((q) =>
                q.localId === item.localId ? { ...q, progressLabel: lbl } : q,
              ),
            );
          },
        });

        if (!res.ok || !res.documentId) {
          failCount += 1;
          setQueue((prev) =>
            prev.map((q) =>
              q.localId === item.localId
                ? {
                    ...q,
                    status: "failed",
                    progressLabel: undefined,
                    error: res.error ?? "Upload failed.",
                  }
                : q,
            ),
          );
          return;
        }

        if (res.duplicateOfExisting) {
          dupCount += 1;
          setQueue((prev) =>
            prev.map((q) =>
              q.localId === item.localId
                ? {
                    ...q,
                    status: "duplicate",
                    documentId: res.documentId,
                    objectKey: res.objectKey,
                    progressLabel: undefined,
                  }
                : q,
            ),
          );
          return;
        }

        const docRecord: DocumentMetadataRecord = {
          id: res.documentId,
          workspaceId,
          workspaceName: wsName,
          category: sysCategory,
          customCategoryId,
          customCategoryName: customCatName,
          title: cleanTitle,
          fileName: res.fileName ?? item.fileName,
          mimeType: res.mimeType ?? item.mimeType,
          fileSizeBytes: item.fileSizeBytes,
          r2ObjectKey: res.objectKey ?? `pending-${res.documentId}`,
          personId: null,
          personName: null,
          transactionId: null,
          transactionPurpose: null,
          projectId: null,
          projectName: null,
          createdAt: new Date().toISOString(),
        };
        newlyUploadedDocs.push(docRecord);

        setQueue((prev) =>
          prev.map((q) =>
            q.localId === item.localId
              ? {
                  ...q,
                  status: "uploaded",
                  documentId: res.documentId,
                  objectKey: res.objectKey,
                  progressLabel: undefined,
                }
              : q,
          ),
        );
      });

      const parts: string[] = [];
      if (newlyUploadedDocs.length > 0) {
        parts.push(
          `${newlyUploadedDocs.length} document${newlyUploadedDocs.length === 1 ? "" : "s"} uploaded`,
        );
      }
      if (dupCount > 0) {
        parts.push(
          `${dupCount} duplicate${dupCount === 1 ? "" : "s"} skipped (existing kept)`,
        );
      }
      if (failCount > 0) {
        parts.push(`${failCount} failed`);
      }

      const summary = parts.join(" · ") || "Batch finished.";
      if (failCount > 0) {
        setBatchError(
          `${summary}. Click "Retry Failed" to retry only the failed files.`,
        );
      } else {
        setBatchMessage(summary);
      }

      if (newlyUploadedDocs.length > 0 || dupCount > 0) {
        onBatchComplete(newlyUploadedDocs, summary);
      }
    } catch {
      setBatchError("Unexpected error during batch upload.");
    } finally {
      uploadInFlightRef.current = false;
      setUploading(false);
    }
  }

  async function handleShareGrouped() {
    if (!groupedPrepared) return;
    const res = await shareFileWithSystemSheet({
      file: groupedPrepared.file,
      title: groupedTitle.trim() || groupedPrepared.file.name,
      text: `Sharing ${groupedTitle.trim() || groupedPrepared.file.name}`,
    });
    if (!res.ok && res.method === "unsupported") {
      triggerBrowserFileDownload(
        groupedPrepared.file,
        groupedPrepared.file.name,
      );
      setBatchMessage(
        "Direct file sharing is not supported by this browser. File downloaded for manual sharing.",
      );
    }
  }

  const progressPct =
    stats.validCount > 0
      ? Math.round((stats.completedCount / stats.validCount) * 100)
      : 0;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && handleSafeClose()}>
      <DialogContent className="flex max-h-[92dvh] w-[calc(100vw-0.75rem)] max-w-2xl flex-col gap-4 overflow-y-auto p-4 sm:p-6">
        <DialogHeader className="pr-8">
          <DialogTitle className="flex items-center gap-2">
            <UploadCloud className="h-4 w-4 text-[var(--primary)]" />
            Upload Documents
          </DialogTitle>
          <DialogDescription>
            Upload multiple pages as one combined document, or upload separate
            files individually (max {R2_MAX_FILE_MB} MB per input file).
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* 1. Upload Mode Selector */}
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-[var(--foreground)]">
              1. Upload Mode *
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                disabled={uploading || Boolean(groupedPrepared?.uploadedDocId)}
                onClick={() => {
                  setUploadMode("one_document");
                  setBatchError(null);
                }}
                className={cn(
                  "flex items-start gap-2.5 rounded-xl p-3 text-left transition-colors cursor-pointer disabled:opacity-50",
                  uploadMode === "one_document"
                    ? "bg-[var(--primary)]/12 text-[var(--foreground)] ring-1 ring-[var(--primary)]/50"
                    : "bg-[var(--surface-subtle)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                )}
              >
                <FilePlus2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--primary)]" />
                <div>
                  <p className="text-xs font-semibold text-[var(--foreground)]">
                    One Document
                  </p>
                  <p className="text-[11px] leading-snug text-[var(--muted-foreground)]">
                    Combine front &amp; back or multi-page scans into one PDF
                    record (e.g. Aadhaar Card).
                  </p>
                </div>
              </button>

              <button
                type="button"
                disabled={uploading || Boolean(groupedPrepared?.uploadedDocId)}
                onClick={() => {
                  setUploadMode("separate_documents");
                  clearGroupedPrepared();
                  setBatchError(null);
                }}
                className={cn(
                  "flex items-start gap-2.5 rounded-xl p-3 text-left transition-colors cursor-pointer disabled:opacity-50",
                  uploadMode === "separate_documents"
                    ? "bg-[var(--primary)]/12 text-[var(--foreground)] ring-1 ring-[var(--primary)]/50"
                    : "bg-[var(--surface-subtle)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                )}
              >
                <Layers className="mt-0.5 h-4 w-4 shrink-0 text-[var(--primary)]" />
                <div>
                  <p className="text-xs font-semibold text-[var(--foreground)]">
                    Separate Documents
                  </p>
                  <p className="text-[11px] leading-snug text-[var(--muted-foreground)]">
                    Upload multiple unrelated files as individual Vault cards.
                  </p>
                </div>
              </button>
            </div>
          </div>

          {/* 2. Destination Selection */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-[var(--foreground)]">
              2. Destination *
            </label>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                disabled={uploading}
                onClick={() => {
                  setDestKind("personal");
                  setWorkspaceId(defaultPersonalId);
                  setCategorySelection("other");
                }}
                className={cn(
                  "flex flex-col items-center gap-1 rounded-xl p-2.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50",
                  destKind === "personal"
                    ? "bg-[var(--net-bg)] text-[var(--net-text)] ring-1 ring-[var(--net-border)]"
                    : "bg-[var(--surface-subtle)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                )}
              >
                <User className="h-4 w-4" />
                <span>My Personal</span>
              </button>

              <button
                type="button"
                disabled={uploading || companyWorkspaces.length === 0}
                onClick={() => {
                  setDestKind("company");
                  setWorkspaceId(companyWorkspaces[0]?.id || defaultPersonalId);
                  setCategorySelection("gst_documents");
                }}
                className={cn(
                  "flex flex-col items-center gap-1 rounded-xl p-2.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40",
                  destKind === "company"
                    ? "bg-[var(--primary)]/12 text-[var(--primary)] ring-1 ring-[var(--primary)]/40"
                    : "bg-[var(--surface-subtle)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                )}
              >
                <Building2 className="h-4 w-4" />
                <span>Company</span>
              </button>

              <button
                type="button"
                disabled={uploading}
                onClick={() => {
                  setDestKind("property");
                  setWorkspaceId(defaultPersonalId);
                  setCategorySelection("property_documents");
                }}
                className={cn(
                  "flex flex-col items-center gap-1 rounded-xl p-2.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50",
                  destKind === "property"
                    ? "bg-[var(--money-in-bg)] text-[var(--money-in-text)] ring-1 ring-[var(--money-in-border)]"
                    : "bg-[var(--surface-subtle)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                )}
              >
                <Landmark className="h-4 w-4" />
                <span>Property Docs</span>
              </button>
            </div>

            {(destKind === "company" || destKind === "property") && (
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--muted-foreground)]">
                  {destKind === "property"
                    ? "Property Owner (General or Company) *"
                    : "Select Company *"}
                </label>
                <select
                  disabled={uploading}
                  value={workspaceId}
                  onChange={(e) => setWorkspaceId(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                >
                  {destKind === "property" &&
                    personalWorkspaces.map((w) => (
                      <option key={w.id} value={w.id}>
                        General (My Personal)
                      </option>
                    ))}
                  {companyWorkspaces.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* 3. Folder / Category */}
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-[var(--foreground)]">
                3. Folder / Category *
              </label>
              <button
                type="button"
                disabled={uploading}
                onClick={() => onOpenCreateFolder(workspaceId)}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--primary)] hover:underline cursor-pointer disabled:opacity-50"
              >
                <FolderPlus className="h-3 w-3" />+ Create Folder
              </button>
            </div>
            <select
              disabled={uploading}
              value={categorySelection}
              onChange={(e) => setCategorySelection(e.target.value)}
              className={SELECT_CONTROL_CLASS}
            >
              <optgroup label="System Categories">
                {DOCUMENT_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c.replaceAll("_", " ")}
                  </option>
                ))}
              </optgroup>
              {customCategories.length > 0 && (
                <optgroup label="Custom Folders">
                  {customCategories.map((c) => (
                    <option key={c.id} value={`custom:${c.id}`}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>

          {/* 4. Document Title (One Document Mode) */}
          {uploadMode === "one_document" && (
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-[var(--foreground)]">
                4. Document Title *
              </label>
              <Input
                disabled={uploading || Boolean(groupedPrepared?.uploadedDocId)}
                value={groupedTitle}
                onChange={(e) => {
                  setGroupedTitle(e.target.value);
                  clearGroupedPrepared();
                }}
                placeholder="e.g. Aadhaar Card, PAN Card, Sale Deed"
                className="font-medium"
              />
            </div>
          )}

          {/* 5. File Selection Dropzone */}
          {!groupedPrepared?.uploadedDocId && (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                if (!uploading) setIsDragging(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                setIsDragging(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                if (uploading) return;
                if (e.dataTransfer.files?.length) {
                  addFilesToQueue(e.dataTransfer.files);
                }
              }}
              className={cn(
                "flex flex-col items-center justify-center gap-2 rounded-2xl px-4 py-4 text-center transition-colors",
                isDragging
                  ? "bg-[var(--primary)]/10 ring-2 ring-[var(--primary)]"
                  : "bg-[var(--surface-subtle)]/80",
              )}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.mp3,.m4a,.webm,.ogg,.wav,.csv,image/*,application/pdf,audio/*"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    addFilesToQueue(e.target.files);
                  }
                  e.target.value = "";
                }}
                className="hidden"
              />

              <UploadCloud className="h-5 w-5 text-[var(--primary)]" />
              <div className="space-y-0.5">
                <p className="text-xs font-semibold text-[var(--foreground)]">
                  {uploadMode === "one_document"
                    ? "Select front & back images or PDF pages"
                    : "Drag & drop multiple files here, or browse"}
                </p>
                <p className="text-[11px] text-[var(--muted-foreground)]">
                  JPG, PNG, WEBP, HEIC, PDF · Max {R2_MAX_FILE_MB} MB per input file
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                <Plus className="h-3.5 w-3.5" />
                {queue.length > 0 ? "Add More Files" : "Select Files"}
              </Button>
            </div>
          )}

          {/* Queue / Page List */}
          {queue.length > 0 && !groupedPrepared?.uploadedDocId && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[var(--foreground)]">
                  {uploadMode === "one_document"
                    ? `Pages (${queue.length}) · ${formatBytes(stats.totalBytes)}`
                    : `Files (${stats.totalCount}) · ${formatBytes(stats.totalBytes)}`}
                </span>
                {uploadMode === "separate_documents" &&
                  (uploading || stats.completedCount > 0) && (
                    <span className="text-[11px] font-medium text-[var(--muted-foreground)]">
                      {stats.completedCount} of {stats.validCount} completed (
                      {progressPct}%)
                    </span>
                  )}
              </div>

              {uploadMode === "separate_documents" &&
                (uploading || stats.completedCount > 0) && (
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]">
                    <div
                      className="h-full bg-[var(--primary)] transition-all duration-200"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                )}

              <div className="max-h-60 space-y-2 overflow-y-auto pr-1">
                {queue.map((item, idx) => {
                  const typeLabel = getShortTypeLabel(
                    item.mimeType,
                    item.fileName,
                  );
                  const canEditSeparateTitle =
                    uploadMode === "separate_documents" &&
                    (item.status === "queued" || item.status === "failed");
                  const canRemove = item.status !== "uploading" && !uploading;

                  return (
                    <div
                      key={item.localId}
                      className="flex items-start gap-3 rounded-xl bg-[var(--surface-subtle)]/70 p-2.5"
                    >
                      {/* Thumbnail or File Icon */}
                      <div className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[var(--surface)]">
                        {item.previewUrl ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={item.previewUrl}
                            alt={item.fileName}
                            className="h-full w-full object-cover"
                          />
                        ) : typeLabel === "PDF" ? (
                          <FileText className="h-5 w-5 text-[var(--money-out-text)]" />
                        ) : typeLabel === "AUDIO" ? (
                          <FileAudio className="h-5 w-5 text-[var(--pending-text)]" />
                        ) : (
                          <FileSpreadsheet className="h-5 w-5 text-[var(--money-in-text)]" />
                        )}
                      </div>

                      {/* Title / Page Label + File Info */}
                      <div className="min-w-0 flex-1 space-y-1">
                        {uploadMode === "one_document" ? (
                          <p className="truncate text-xs font-semibold text-[var(--foreground)]">
                            Page {idx + 1} · {item.fileName}
                          </p>
                        ) : canEditSeparateTitle ? (
                          <Input
                            value={item.title}
                            onChange={(e) =>
                              updateItemTitle(item.localId, e.target.value)
                            }
                            placeholder="Enter document title"
                            className="h-7 bg-[var(--surface)] text-xs font-medium"
                          />
                        ) : (
                          <p className="truncate text-xs font-semibold text-[var(--foreground)]">
                            {item.title || item.fileName}
                          </p>
                        )}

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--muted-foreground)]">
                          {uploadMode === "separate_documents" && (
                            <>
                              <span className="max-w-[180px] truncate">
                                {item.fileName}
                              </span>
                              <span>·</span>
                            </>
                          )}
                          <span>{typeLabel}</span>
                          <span>·</span>
                          <span>{formatBytes(item.fileSizeBytes)}</span>
                        </div>

                        {item.status === "uploading" && (
                          <p className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--primary)]">
                            <Loader2 className="h-3 w-3 animate-spin" />
                            {item.progressLabel || "Uploading..."}
                          </p>
                        )}
                        {item.status === "uploaded" && (
                          <p className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--money-in-text)]">
                            <CheckCircle2 className="h-3 w-3" />
                            Uploaded to Vault
                          </p>
                        )}
                        {item.status === "duplicate" && (
                          <p className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--net-text)]">
                            <CheckCircle2 className="h-3 w-3" />
                            Identical file already in workspace — existing kept
                          </p>
                        )}
                        {(item.status === "failed" ||
                          item.status === "invalid") && (
                          <p className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--money-out-text)]">
                            <AlertCircle className="h-3 w-3 shrink-0" />
                            {item.error || "Upload failed."}
                          </p>
                        )}
                      </div>

                      {/* Reorder (One Document) / Retry / Remove */}
                      <div className="flex shrink-0 items-center gap-0.5">
                        {uploadMode === "one_document" && !uploading && (
                          <>
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => moveQueueItem(idx, -1)}
                              className="rounded-lg p-1 text-[var(--muted-foreground)] hover:bg-[var(--surface)] disabled:opacity-30 cursor-pointer"
                              title="Move page up"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === queue.length - 1}
                              onClick={() => moveQueueItem(idx, 1)}
                              className="rounded-lg p-1 text-[var(--muted-foreground)] hover:bg-[var(--surface)] disabled:opacity-30 cursor-pointer"
                              title="Move page down"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                        {uploadMode === "separate_documents" &&
                          item.status === "failed" &&
                          !uploading && (
                            <button
                              type="button"
                              onClick={() =>
                                void runSeparateUploadBatch(
                                  new Set([item.localId]),
                                )
                              }
                              className="rounded-lg p-1.5 text-[var(--primary)] hover:bg-[var(--surface)] cursor-pointer"
                              title="Retry this file"
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                            </button>
                          )}
                        {canRemove && (
                          <button
                            type="button"
                            onClick={() => removeQueueItem(item.localId)}
                            className="rounded-lg p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--surface)] hover:text-[var(--money-out-text)] cursor-pointer"
                            title="Remove"
                            aria-label={`Remove ${item.fileName}`}
                          >
                            {item.status === "uploaded" ||
                            item.status === "duplicate" ? (
                              <X className="h-3.5 w-3.5" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Layout options for One Document mode */}
              {uploadMode === "one_document" && validQueueItems.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--surface-subtle)]/70 px-3 py-2 text-xs">
                  {validImageCount > 1 ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-[var(--muted-foreground)]">
                        PDF Layout:
                      </span>
                      <select
                        disabled={uploading}
                        value={imagesPerPage}
                        onChange={(e) => {
                          setImagesPerPage(Number(e.target.value) as 1 | 2);
                          clearGroupedPrepared();
                        }}
                        className="rounded-lg bg-[var(--surface)] px-2 py-1 text-xs font-medium text-[var(--foreground)]"
                      >
                        <option value={1}>One image per page (Default)</option>
                        <option value={2}>
                          Fit 2 images per A4 page (Front &amp; Back)
                        </option>
                      </select>
                    </div>
                  ) : isSingleImage ? (
                    <label className="flex items-center gap-2 text-xs font-medium text-[var(--foreground)] cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={uploading}
                        checked={convertSingleImageToPdf}
                        onChange={(e) => {
                          setConvertSingleImageToPdf(e.target.checked);
                          clearGroupedPrepared();
                        }}
                      />
                      Convert single image to PDF
                    </label>
                  ) : (
                    <span className="text-[11px] text-[var(--muted-foreground)]">
                      {isSingleExistingPdf
                        ? "Single PDF will upload directly without reconversion."
                        : "Files will be combined into one PDF in the order shown above."}
                    </span>
                  )}

                  {(willCombineToPdf || isSingleExistingPdf) && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={uploading}
                      onClick={() => void handlePreviewGrouped()}
                    >
                      <Eye className="h-3.5 w-3.5" />
                      {groupedPreviewOpen ? "Hide Preview" : "Preview PDF"}
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Inline Grouped Preview (before or after upload) */}
          {groupedPreviewOpen && groupedPrepared && (
            <div className="overflow-hidden rounded-xl bg-[var(--surface-subtle)]">
              {groupedPrepared.isPdf ? (
                <iframe
                  src={groupedPrepared.objectUrl}
                  title={groupedTitle || groupedPrepared.file.name}
                  className="h-[44vh] w-full bg-white"
                />
              ) : (
                <div className="flex max-h-[44vh] items-center justify-center p-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={groupedPrepared.objectUrl}
                    alt={groupedTitle || groupedPrepared.file.name}
                    className="max-h-[40vh] w-auto max-w-full rounded-lg object-contain"
                  />
                </div>
              )}
            </div>
          )}

          {/* Destination Confirmation */}
          <div className="rounded-xl bg-[var(--surface-subtle)] px-3 py-2 text-xs text-[var(--muted-foreground)]">
            Saving{" "}
            {uploadMode === "one_document"
              ? groupedTitle.trim()
                ? `"${groupedTitle.trim()}"`
                : "1 combined document"
              : `${stats.validCount} file${stats.validCount === 1 ? "" : "s"}`}{" "}
            to:{" "}
            <strong className="font-semibold text-[var(--foreground)]">
              {destinationSummary}
            </strong>
          </div>

          {batchError && (
            <div className="space-y-2 rounded-xl bg-[var(--money-out-bg)] px-3 py-2.5 text-xs text-[var(--money-out-text)]">
              <p>{batchError}</p>
              {uploadMode === "one_document" &&
                batchError.includes(`${R2_MAX_FILE_MB} MB`) &&
                willCombineToPdf && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={uploading}
                    onClick={() => void handleUploadOneDocument(true)}
                  >
                    Optimize Size &amp; Upload
                  </Button>
                )}
            </div>
          )}

          {batchMessage && (
            <div className="space-y-2.5 rounded-xl bg-[var(--money-in-bg)] px-3.5 py-3 text-xs text-[var(--money-in-text)]">
              <p className="font-semibold">{batchMessage}</p>
              {uploadMode === "one_document" && groupedPrepared && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setGroupedPreviewOpen((p) => !p)}
                  >
                    <Eye className="h-3.5 w-3.5" />
                    {groupedPreviewOpen ? "Hide Preview" : "Preview"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void handleShareGrouped()}
                  >
                    <Share2 className="h-3.5 w-3.5" />
                    Share
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      triggerBrowserFileDownload(
                        groupedPrepared.file,
                        groupedPrepared.file.name,
                      )
                    }
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* Footer Actions */}
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              disabled={uploading}
              onClick={handleSafeClose}
            >
              {groupedPrepared?.uploadedDocId ||
              (uploadMode === "separate_documents" &&
                stats.completedCount > 0 &&
                stats.pendingRetryCount === 0)
                ? "Done"
                : "Close"}
            </Button>

            {uploadMode === "one_document" && !groupedPrepared?.uploadedDocId && (
              <Button
                type="button"
                disabled={
                  !r2Configured || uploading || validQueueItems.length === 0
                }
                onClick={() => void handleUploadOneDocument(false)}
              >
                {uploading ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {progressLabel || "Uploading..."}
                  </>
                ) : (
                  <>
                    <UploadCloud className="h-3.5 w-3.5" />
                    Upload Document
                  </>
                )}
              </Button>
            )}

            {uploadMode === "separate_documents" &&
              stats.failedCount > 0 &&
              !uploading && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    const failedIds = new Set(
                      queue
                        .filter((i) => i.status === "failed")
                        .map((i) => i.localId),
                    );
                    void runSeparateUploadBatch(failedIds);
                  }}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Retry Failed ({stats.failedCount})
                </Button>
              )}

            {uploadMode === "separate_documents" && stats.queuedCount > 0 && (
              <Button
                type="button"
                disabled={!r2Configured || uploading || stats.queuedCount === 0}
                onClick={() => {
                  const queuedIds = new Set(
                    queue
                      .filter((i) => i.status === "queued")
                      .map((i) => i.localId),
                  );
                  void runSeparateUploadBatch(queuedIds);
                }}
              >
                {uploading ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Uploading ({stats.completedCount}/{stats.validCount})...
                  </>
                ) : (
                  <>
                    <UploadCloud className="h-3.5 w-3.5" />
                    Upload{" "}
                    {stats.queuedCount === 1
                      ? "1 Document"
                      : `${stats.queuedCount} Documents`}
                  </>
                )}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
