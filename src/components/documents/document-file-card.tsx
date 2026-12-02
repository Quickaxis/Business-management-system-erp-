"use client";

import * as React from "react";
import Link from "next/link";
import {
  Building2,
  Download,
  Edit3,
  Eye,
  FileAudio,
  FileImage,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  FolderKanban,
  IndianRupee,
  MoreHorizontal,
  Share2,
  Trash2,
  User,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { DocumentMetadataRecord } from "@/types/workspace";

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

function getFileTypeLabel(mimeType: string): string {
  const m = mimeType.toLowerCase();
  if (m === "application/pdf") return "PDF";
  if (m === "image/jpeg" || m === "image/jpg") return "JPG";
  if (m === "image/png") return "PNG";
  if (m === "image/webp") return "WEBP";
  if (m === "image/heic") return "HEIC";
  if (m.startsWith("audio/")) return "Audio";
  if (m.includes("spreadsheet") || m.includes("excel") || m.includes("csv")) {
    return "Sheet";
  }
  return "File";
}

function isPreviewableImage(mimeType: string): boolean {
  const m = mimeType.toLowerCase();
  return (
    m === "image/jpeg" ||
    m === "image/jpg" ||
    m === "image/png" ||
    m === "image/webp"
  );
}

function isConvertibleImage(mimeType: string): boolean {
  const m = mimeType.toLowerCase();
  return isPreviewableImage(m) || m === "image/heic";
}

function renderLargeTypeBadge(mimeType: string) {
  const m = mimeType.toLowerCase();
  if (m === "application/pdf") {
    return (
      <div className="flex flex-col items-center gap-1 text-[var(--money-out-text)]">
        <FileText className="h-8 w-8" strokeWidth={1.6} />
        <span className="rounded bg-[var(--money-out-bg)] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider">
          PDF
        </span>
      </div>
    );
  }
  if (m.startsWith("image/")) {
    return (
      <div className="flex flex-col items-center gap-1 text-[var(--net-text)]">
        <FileImage className="h-8 w-8" strokeWidth={1.6} />
        <span className="rounded bg-[var(--net-bg)] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider">
          IMAGE
        </span>
      </div>
    );
  }
  if (m.startsWith("audio/")) {
    return (
      <div className="flex flex-col items-center gap-1 text-[var(--pending-text)]">
        <FileAudio className="h-8 w-8" strokeWidth={1.6} />
        <span className="rounded bg-[var(--pending-bg)] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider">
          AUDIO
        </span>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center gap-1 text-[var(--money-in-text)]">
      <FileSpreadsheet className="h-8 w-8" strokeWidth={1.6} />
      <span className="rounded bg-[var(--money-in-bg)] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider">
        FILE
      </span>
    </div>
  );
}

export function DocumentFileCard({
  doc,
  isPersonal,
  selected,
  onToggleSelect,
  onPreview,
  onDownload,
  onShare,
  onConvertToPdf,
  onEdit,
  onDelete,
}: {
  doc: DocumentMetadataRecord;
  isPersonal: boolean;
  selected: boolean;
  onToggleSelect: () => void;
  onPreview: () => void;
  onDownload: () => void;
  onShare: () => void;
  onConvertToPdf: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const showImageThumb = isPreviewableImage(doc.mimeType);
  const convertible = isConvertibleImage(doc.mimeType);
  const categoryLabel =
    doc.customCategoryName ?? doc.category.replaceAll("_", " ");
  const fileTypeLabel = getFileTypeLabel(doc.mimeType);

  return (
    <div
      className={`group flex flex-col overflow-hidden rounded-2xl bg-[var(--surface)] shadow-2xs transition-all hover:shadow-sm ${
        selected
          ? "ring-2 ring-[var(--primary)]"
          : "border border-[var(--border)]/60"
      }`}
    >
      {/* Thumbnail / Type Stage */}
      <div className="relative h-36 w-full overflow-hidden bg-[var(--surface-subtle)]/80">
        <label className="absolute left-2.5 top-2.5 z-10 flex h-5 w-5 items-center justify-center rounded-md bg-[var(--surface)]/90 shadow-xs cursor-pointer">
          <input
            type="checkbox"
            checked={selected}
            onChange={onToggleSelect}
            aria-label={`Select ${doc.title}`}
            className="h-3.5 w-3.5 accent-[var(--primary)]"
          />
        </label>

        <button
          type="button"
          onClick={onPreview}
          className="flex h-full w-full items-center justify-center cursor-pointer focus:outline-none"
          title={`Preview ${doc.title}`}
        >
          {showImageThumb ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={`/api/documents/${encodeURIComponent(doc.id)}/content`}
              alt={doc.title}
              loading="lazy"
              className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
            />
          ) : (
            renderLargeTypeBadge(doc.mimeType)
          )}
        </button>
      </div>

      {/* Metadata & Compact Actions */}
      <div className="flex flex-1 flex-col justify-between gap-2.5 p-3.5">
        <div className="space-y-1.5">
          <button
            type="button"
            onClick={onPreview}
            className="line-clamp-2 text-left text-sm font-semibold leading-snug text-[var(--foreground)] hover:text-[var(--primary)] cursor-pointer"
          >
            {doc.title}
          </button>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
            <span className="rounded-md bg-[var(--surface-subtle)] px-2 py-0.5 font-medium capitalize text-[var(--foreground)]">
              {categoryLabel}
            </span>
            <span className="inline-flex items-center gap-1">
              {isPersonal ? (
                <User className="h-3 w-3" />
              ) : (
                <Building2 className="h-3 w-3" />
              )}
              {isPersonal ? "Personal" : doc.workspaceName}
            </span>
          </div>

          <p className="text-[11px] text-[var(--muted-foreground)]">
            {fileTypeLabel} · {formatBytes(doc.fileSizeBytes)} ·{" "}
            {formatShortDate(doc.createdAt)}
          </p>

          {(doc.personName || doc.transactionId || doc.projectId) && (
            <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px]">
              {doc.personId && doc.personName && (
                <Link
                  href={`/people/${doc.personId}`}
                  className="inline-flex items-center gap-1 text-[var(--net-text)] hover:underline"
                >
                  <User className="h-3 w-3" />
                  {doc.personName}
                </Link>
              )}
              {doc.transactionId && (
                <Link
                  href={`/money/${doc.transactionId}`}
                  className="inline-flex items-center gap-1 text-[var(--money-in-text)] hover:underline"
                >
                  <IndianRupee className="h-3 w-3" />
                  {doc.transactionPurpose ?? "Transaction"}
                </Link>
              )}
              {doc.projectId && (
                <Link
                  href="/projects"
                  className="inline-flex items-center gap-1 text-[var(--foreground)] hover:underline"
                >
                  <FolderKanban className="h-3 w-3" />
                  {doc.projectName ?? "Project"}
                </Link>
              )}
            </div>
          )}
        </div>

        {/* Compact Action Row */}
        <div className="flex items-center justify-between gap-1 pt-2 border-t border-[var(--border)]/50">
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={onPreview}
            >
              <Eye className="h-3.5 w-3.5" />
              Preview
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={onShare}
            >
              <Share2 className="h-3.5 w-3.5" />
              Share
            </Button>
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-7 w-7"
                aria-label={`More actions for ${doc.title}`}
              >
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={onDownload}>
                <Download className="h-3.5 w-3.5" />
                Download
              </DropdownMenuItem>
              {convertible && (
                <DropdownMenuItem onClick={onConvertToPdf}>
                  <FilePlus2 className="h-3.5 w-3.5" />
                  Convert to PDF
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={onEdit}>
                <Edit3 className="h-3.5 w-3.5" />
                Edit / Rename / Move
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={onDelete}
                className="text-[var(--money-out-text)] focus:text-[var(--money-out-text)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Move to Recycle Bin
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>
  );
}
