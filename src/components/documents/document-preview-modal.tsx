"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  Download,
  Edit3,
  FilePlus2,
  FileText,
  FolderKanban,
  IndianRupee,
  Loader2,
  Maximize,
  Minimize,
  RotateCw,
  Share2,
  User,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { DocumentMetadataRecord } from "@/types/workspace";

const PdfJsViewer = dynamic(
  () =>
    import("@/components/documents/pdf-js-viewer").then(
      (mod) => mod.PdfJsViewer,
    ),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full min-h-[300px] items-center justify-center gap-2 text-xs text-[var(--muted-foreground)]">
        <Loader2 className="h-5 w-5 animate-spin text-[var(--primary)]" />
        <span>Initializing PDF viewer...</span>
      </div>
    ),
  },
);

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(d);
}

export function DocumentPreviewModal({
  doc,
  open,
  onClose,
  onDownload,
  onShare,
  onConvertToPdf,
  onEdit,
}: {
  doc: DocumentMetadataRecord | null;
  open: boolean;
  onClose: () => void;
  onDownload: (doc: DocumentMetadataRecord) => void;
  onShare: (doc: DocumentMetadataRecord) => void;
  onConvertToPdf: (doc: DocumentMetadataRecord) => void;
  onEdit: (doc: DocumentMetadataRecord) => void;
}) {
  const imageStageRef = React.useRef<HTMLDivElement>(null);
  const [imageState, setImageState] = React.useState<{
    docId: string;
    scale: number;
    rotation: number;
  } | null>(null);
  const [imageFullscreen, setImageFullscreen] = React.useState(false);

  React.useEffect(() => {
    function onFsChange() {
      setImageFullscreen(Boolean(document.fullscreenElement));
    }
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  if (!doc) return null;

  const activeImageScale =
    imageState?.docId === doc.id ? imageState.scale : 1;
  const activeImageRotation =
    imageState?.docId === doc.id ? imageState.rotation : 0;

  const mime = doc.mimeType.toLowerCase();
  const isPdf = mime === "application/pdf";
  const isPreviewableImage =
    mime === "image/jpeg" ||
    mime === "image/jpg" ||
    mime === "image/png" ||
    mime === "image/webp";
  const isConvertibleImage = isPreviewableImage || mime === "image/heic";

  const contentUrl = `/api/documents/${encodeURIComponent(doc.id)}/content`;
  const categoryLabel =
    doc.customCategoryName ?? doc.category.replaceAll("_", " ");

  async function toggleImageFullscreen() {
    const el = imageStageRef.current;
    if (!el) return;
    try {
      if (!document.fullscreenElement) {
        await el.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore if fullscreen is blocked
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex h-[97dvh] w-[calc(100vw-0.25rem)] max-w-none flex-col gap-2.5 overflow-hidden p-3 sm:h-[93dvh] sm:w-[95vw] sm:max-w-7xl sm:p-4">
        {/* Header: Title, Compact Metadata, Action Toolbar */}
        <div className="flex shrink-0 flex-col gap-2 pr-8 sm:flex-row sm:items-center sm:justify-between">
          <DialogHeader className="min-w-0 space-y-0.5 text-left">
            <DialogTitle className="truncate text-sm font-semibold sm:text-base">
              {doc.title}
            </DialogTitle>
            <DialogDescription className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
              <span className="font-medium capitalize text-[var(--foreground)]">
                {categoryLabel}
              </span>
              <span>·</span>
              <span>{doc.workspaceName}</span>
              <span>·</span>
              <span>{formatBytes(doc.fileSizeBytes)}</span>
              <span>·</span>
              <span>{formatShortDate(doc.createdAt)}</span>
              {doc.personId && doc.personName && (
                <>
                  <span>·</span>
                  <Link
                    href={`/people/${doc.personId}`}
                    className="inline-flex items-center gap-1 text-[var(--net-text)] hover:underline"
                  >
                    <User className="h-3 w-3" />
                    {doc.personName}
                  </Link>
                </>
              )}
              {doc.transactionId && (
                <>
                  <span>·</span>
                  <Link
                    href={`/money/${doc.transactionId}`}
                    className="inline-flex items-center gap-1 text-[var(--money-in-text)] hover:underline"
                  >
                    <IndianRupee className="h-3 w-3" />
                    {doc.transactionPurpose ?? "Transaction"}
                  </Link>
                </>
              )}
              {doc.projectId && (
                <>
                  <span>·</span>
                  <Link
                    href="/projects"
                    className="inline-flex items-center gap-1 text-[var(--foreground)] hover:underline"
                  >
                    <FolderKanban className="h-3 w-3" />
                    {doc.projectName ?? "Project"}
                  </Link>
                </>
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-wrap items-center gap-1.5">
            {isPreviewableImage && (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2"
                  onClick={() =>
                    setImageState({
                      docId: doc.id,
                      scale: Math.max(0.5, activeImageScale - 0.25),
                      rotation: activeImageRotation,
                    })
                  }
                  title="Zoom out"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-[11px]"
                  onClick={() =>
                    setImageState({
                      docId: doc.id,
                      scale: 1,
                      rotation: activeImageRotation,
                    })
                  }
                >
                  {Math.round(activeImageScale * 100)}%
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2"
                  onClick={() =>
                    setImageState({
                      docId: doc.id,
                      scale: Math.min(3, activeImageScale + 0.25),
                      rotation: activeImageRotation,
                    })
                  }
                  title="Zoom in"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2"
                  onClick={() =>
                    setImageState({
                      docId: doc.id,
                      scale: activeImageScale,
                      rotation: (activeImageRotation + 90) % 360,
                    })
                  }
                  title="Rotate 90°"
                >
                  <RotateCw className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2"
                  onClick={() => void toggleImageFullscreen()}
                  title={imageFullscreen ? "Exit fullscreen" : "Fullscreen"}
                >
                  {imageFullscreen ? (
                    <Minimize className="h-3.5 w-3.5" />
                  ) : (
                    <Maximize className="h-3.5 w-3.5" />
                  )}
                </Button>
              </>
            )}

            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={() => onEdit(doc)}
            >
              <Edit3 className="h-3.5 w-3.5" />
              Edit
            </Button>
            {isConvertibleImage && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => {
                  onClose();
                  onConvertToPdf(doc);
                }}
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                <span className="sm:hidden">PDF</span>
                <span className="hidden sm:inline">Convert to PDF</span>
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={() => onShare(doc)}
            >
              <Share2 className="h-3.5 w-3.5" />
              Share
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-7 text-xs"
              onClick={() => onDownload(doc)}
            >
              <Download className="h-3.5 w-3.5" />
              Download
            </Button>
          </div>
        </div>

        {/* Maximum-Space Preview Stage */}
        <div className="min-h-0 flex-1 overflow-hidden rounded-xl bg-[var(--surface-subtle)]/75">
          {isPdf ? (
            <PdfJsViewer
              key={contentUrl}
              src={contentUrl}
              title={doc.title}
              onDownload={() => onDownload(doc)}
            />
          ) : isPreviewableImage ? (
            <div
              ref={imageStageRef}
              className="flex h-full w-full items-center justify-center overflow-auto bg-[var(--surface-subtle)] p-2 sm:p-4"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={contentUrl}
                alt={doc.title}
                style={{
                  transform: `scale(${activeImageScale}) rotate(${activeImageRotation}deg)`,
                }}
                className="max-h-full max-w-full rounded-lg object-contain transition-transform duration-150"
              />
            </div>
          ) : (
            <div className="flex h-full min-h-[40dvh] flex-col items-center justify-center gap-3 px-4 py-12 text-center">
              <FileText className="h-10 w-10 text-[var(--muted-foreground)]" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-[var(--foreground)]">
                  Preview not available for {doc.mimeType}
                </p>
                <p className="text-xs text-[var(--muted-foreground)]">
                  Download this file safely to open it on your device.
                </p>
              </div>
              <Button type="button" onClick={() => onDownload(doc)}>
                <Download className="h-4 w-4" />
                Download {doc.fileName}
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
