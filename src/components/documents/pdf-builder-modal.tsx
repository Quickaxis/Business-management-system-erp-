"use client";

import * as React from "react";
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Download,
  Eye,
  FilePlus2,
  Loader2,
  Plus,
  Share2,
  Trash2,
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
  WorkspaceDestinationField,
  resolveDefaultDestinationWorkspaceId,
} from "@/components/workspace/workspace-destination-field";
import { useWorkspace } from "@/context/workspace-context";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import type {
  PdfMarginOption,
  PdfOrientationOption,
  PdfPageSizeOption,
} from "@/lib/documents/pdf-generator";
import {
  shareFileWithSystemSheet,
  triggerBrowserFileDownload,
} from "@/lib/documents/share-utils";
import { uploadDocumentToR2Client } from "@/lib/r2/upload-proof-client";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import { DOCUMENT_CATEGORIES } from "@/lib/validation/business-constants";
import type {
  DocumentCategory,
  DocumentMetadataRecord,
  WorkspaceDocumentCategory,
} from "@/types/workspace";

interface BuilderSourceItem {
  id: string;
  name: string;
  mimeType: string;
  sourceDocId?: string;
  file?: File;
}

export function PdfBuilderModal({
  open,
  onClose,
  initialDocuments,
  customCategoriesByWorkspace,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  initialDocuments: DocumentMetadataRecord[];
  customCategoriesByWorkspace: Record<string, WorkspaceDocumentCategory[]>;
  onSaved?: () => void;
}) {
  const { workspaces, activeWorkspace } = useWorkspace();

  const firstDoc = initialDocuments[0];
  const isSingleExistingPdf =
    initialDocuments.length === 1 &&
    firstDoc?.mimeType.toLowerCase() === "application/pdf";

  const [items, setItems] = React.useState<BuilderSourceItem[]>(() =>
    initialDocuments.map((d) => ({
      id: d.id,
      name: d.title || d.fileName,
      mimeType: d.mimeType,
      sourceDocId: d.id,
    })),
  );
  const [fileName, setFileName] = React.useState(() =>
    firstDoc
      ? `${firstDoc.title.replace(/\.[^.]+$/, "")}.pdf`
      : "combined-document.pdf",
  );
  const [pageSize, setPageSize] = React.useState<PdfPageSizeOption>("a4");
  const [orientation, setOrientation] =
    React.useState<PdfOrientationOption>("portrait");
  const [margin, setMargin] = React.useState<PdfMarginOption>("compact");
  const [fitToPage, setFitToPage] = React.useState(true);

  // Explicitly unchecked by default — generated PDFs must NOT clutter the Vault automatically
  const [saveToVault, setSaveToVault] = React.useState(false);
  const [targetWorkspaceId, setTargetWorkspaceId] = React.useState(
    () =>
      firstDoc?.workspaceId ??
      resolveDefaultDestinationWorkspaceId(workspaces, activeWorkspace),
  );
  const [categorySelection, setCategorySelection] = React.useState(() =>
    firstDoc
      ? firstDoc.customCategoryId
        ? `custom:${firstDoc.customCategoryId}`
        : firstDoc.category
      : "bills",
  );

  const [working, setWorking] = React.useState(false);
  const [progressLabel, setProgressLabel] = React.useState("");
  const [err, setErr] = React.useState<string | null>(null);
  const [infoMsg, setInfoMsg] = React.useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = React.useState(false);

  const [generatedPdf, setGeneratedPdf] = React.useState<{
    file: File;
    objectUrl: string;
    pageCount: number;
    savedDocumentId?: string;
  } | null>(null);

  // Revoke object URL safely when replaced or unmounted
  React.useEffect(() => {
    const url = generatedPdf?.objectUrl;
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [generatedPdf?.objectUrl]);

  // Preload single existing PDF without regenerating it
  React.useEffect(() => {
    if (!open || !isSingleExistingPdf || !firstDoc || generatedPdf) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `/api/documents/${encodeURIComponent(firstDoc.id)}/content`,
          { cache: "no-store" },
        );
        if (!res.ok || cancelled) return;
        const blob = await res.blob();
        if (cancelled) return;
        const pdfFile = new File([blob], firstDoc.fileName, {
          type: "application/pdf",
        });
        const objectUrl = URL.createObjectURL(pdfFile);
        setGeneratedPdf({
          file: pdfFile,
          objectUrl,
          pageCount: 1,
          savedDocumentId: firstDoc.id,
        });
      } catch {
        // User can still add pages or close
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, isSingleExistingPdf, firstDoc, generatedPdf]);

  function handleSafeClose() {
    setPreviewOpen(false);
    setGeneratedPdf(null);
    onClose();
  }

  function moveItem(index: number, delta: -1 | 1) {
    setItems((prev) => {
      const nextIdx = index + delta;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, moved);
      return copy;
    });
  }

  function removeItem(id: string) {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }

  function handleLocalFilesAdded(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(e.target.files ?? []);
    if (picked.length === 0) return;
    setItems((prev) => [
      ...prev,
      ...picked.map((file, idx) => ({
        id: `local-${Date.now()}-${idx}`,
        name: file.name,
        mimeType: file.type || "image/jpeg",
        file,
      })),
    ]);
    e.target.value = "";
  }

  async function handleGenerate() {
    if (working || items.length === 0) return;
    setWorking(true);
    setErr(null);
    setInfoMsg(null);
    setPreviewOpen(false);
    setGeneratedPdf(null);

    try {
      const { generatePdfFromInputs } = await import(
        "@/lib/documents/pdf-generator"
      );

      const result = await generatePdfFromInputs(
        items.map((item) => ({
          id: item.id,
          name: item.name,
          mimeType: item.mimeType,
          loadBytes: async () => {
            if (item.file) {
              return item.file.arrayBuffer();
            }
            if (item.sourceDocId) {
              const res = await fetch(
                `/api/documents/${encodeURIComponent(item.sourceDocId)}/content`,
                { cache: "no-store" },
              );
              if (!res.ok) {
                throw new Error(`Unable to fetch ${item.name} for PDF conversion.`);
              }
              return res.arrayBuffer();
            }
            throw new Error(`Missing source for ${item.name}.`);
          },
        })),
        {
          fileName,
          pageSize,
          orientation,
          margin,
          fitToPage,
        },
        (label) => setProgressLabel(label),
      );

      let savedDocId: string | undefined;
      if (saveToVault && targetWorkspaceId) {
        const isCustom = categorySelection.startsWith("custom:");
        const sysCategory: DocumentCategory = isCustom
          ? "other"
          : (categorySelection as DocumentCategory);
        const customCategoryId = isCustom
          ? categorySelection.slice(7)
          : null;

        setProgressLabel("Saving generated PDF to Document Vault...");
        const up = await uploadDocumentToR2Client({
          workspaceId: targetWorkspaceId,
          category: sysCategory,
          customCategoryId,
          sourceDocumentId: items[0]?.sourceDocId ?? null,
          title: result.file.name.replace(/\.pdf$/i, ""),
          file: result.file,
          onProgress: (lbl) => setProgressLabel(lbl),
        });
        if (!up.ok) {
          setErr(
            up.error ??
              "PDF generated, but saving to Vault failed. You can still preview, share, or download it below.",
          );
        } else {
          savedDocId = up.documentId;
          invalidateModulesForDomain("document");
          onSaved?.();
        }
      }

      const objectUrl = URL.createObjectURL(result.file);
      setGeneratedPdf({
        file: result.file,
        objectUrl,
        pageCount: result.pageCount,
        savedDocumentId: savedDocId,
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Unable to generate PDF.");
    } finally {
      setWorking(false);
      setProgressLabel("");
    }
  }

  async function handleShareGenerated() {
    if (!generatedPdf) return;
    setErr(null);
    setInfoMsg(null);
    const res = await shareFileWithSystemSheet({
      file: generatedPdf.file,
      title: generatedPdf.file.name,
      text: `Sharing ${generatedPdf.file.name}`,
    });
    if (!res.ok && res.method === "unsupported") {
      triggerBrowserFileDownload(generatedPdf.file, generatedPdf.file.name);
      setInfoMsg(
        "Direct file sharing is not supported by this browser. The PDF has been downloaded so you can share it manually.",
      );
    }
  }

  const wsCustomCategories = (
    customCategoriesByWorkspace[targetWorkspaceId] ?? []
  ).filter((c) => !c.archived);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && handleSafeClose()}>
      <DialogContent className="max-w-2xl max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FilePlus2 className="h-4 w-4 text-[var(--primary)]" />
            {isSingleExistingPdf ? "PDF Ready" : "Image & Document to PDF"}
          </DialogTitle>
          <DialogDescription>
            {isSingleExistingPdf
              ? "Your existing PDF is ready to preview, share, or download. Original file is preserved untouched."
              : "Combine images or PDFs into one share-ready PDF. Original files stay untouched."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {!isSingleExistingPdf && (
            <>
              {/* Page Sequence */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--foreground)]">
                    Pages ({items.length})
                  </span>
                  <label className="inline-flex items-center gap-1 rounded-lg bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--surface-hover)] cursor-pointer transition-colors">
                    <Plus className="h-3.5 w-3.5" />
                    Add Images / PDFs
                    <input
                      type="file"
                      multiple
                      accept=".jpg,.jpeg,.png,.webp,.heic,.pdf,image/jpeg,image/png,image/webp,image/heic,application/pdf"
                      onChange={handleLocalFilesAdded}
                      className="hidden"
                    />
                  </label>
                </div>

                {items.length === 0 ? (
                  <div className="rounded-xl bg-[var(--surface-subtle)]/70 py-6 text-center text-xs text-[var(--muted-foreground)]">
                    Add one or more images or PDFs above to build your PDF.
                  </div>
                ) : (
                  <div className="max-h-40 overflow-y-auto divide-y divide-[var(--border)]/60 rounded-xl bg-[var(--surface-subtle)]/60">
                    {items.map((item, idx) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0 flex items-center gap-2">
                          <span className="text-[11px] font-semibold text-[var(--muted-foreground)]">
                            #{idx + 1}
                          </span>
                          <span className="truncate font-medium text-[var(--foreground)]">
                            {item.name}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveItem(idx, -1)}
                            className="rounded p-1 text-[var(--muted-foreground)] hover:bg-[var(--surface)] disabled:opacity-30 cursor-pointer"
                            title="Move up"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === items.length - 1}
                            onClick={() => moveItem(idx, 1)}
                            className="rounded p-1 text-[var(--muted-foreground)] hover:bg-[var(--surface)] disabled:opacity-30 cursor-pointer"
                            title="Move down"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeItem(item.id)}
                            className="rounded p-1 text-[var(--money-out-text)] hover:bg-[var(--money-out-bg)] cursor-pointer"
                            title="Remove"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* PDF Layout Options */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-medium text-[var(--muted-foreground)]">
                    Output Filename *
                  </label>
                  <Input
                    value={fileName}
                    onChange={(e) => setFileName(e.target.value)}
                    placeholder="document.pdf"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--muted-foreground)]">
                    Page Size
                  </label>
                  <select
                    value={pageSize}
                    onChange={(e) =>
                      setPageSize(e.target.value as PdfPageSizeOption)
                    }
                    className={SELECT_CONTROL_CLASS}
                  >
                    <option value="a4">A4 (Standard)</option>
                    <option value="original">Original Image Size</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--muted-foreground)]">
                    Orientation
                  </label>
                  <select
                    value={orientation}
                    disabled={pageSize === "original"}
                    onChange={(e) =>
                      setOrientation(e.target.value as PdfOrientationOption)
                    }
                    className={SELECT_CONTROL_CLASS}
                  >
                    <option value="portrait">Portrait</option>
                    <option value="landscape">Landscape</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--muted-foreground)]">
                    Margins
                  </label>
                  <select
                    value={margin}
                    onChange={(e) =>
                      setMargin(e.target.value as PdfMarginOption)
                    }
                    className={SELECT_CONTROL_CLASS}
                  >
                    <option value="compact">Compact (18 pt)</option>
                    <option value="standard">Standard (36 pt)</option>
                    <option value="none">No Margins (0 pt)</option>
                  </select>
                </div>

                <div className="flex items-end pb-1">
                  <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fitToPage}
                      onChange={(e) => setFitToPage(e.target.checked)}
                    />
                    Fit image to page (preserve aspect ratio)
                  </label>
                </div>
              </div>

              {/* Optional Save to Vault (UNCHECKED by default) */}
              <div className="rounded-xl bg-[var(--surface-subtle)]/70 p-3 space-y-3">
                <label className="flex items-center gap-2 text-xs font-medium text-[var(--foreground)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={saveToVault}
                    onChange={(e) => setSaveToVault(e.target.checked)}
                  />
                  Also save generated PDF to Document Vault
                </label>

                {saveToVault && (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <WorkspaceDestinationField
                      value={targetWorkspaceId}
                      onChange={setTargetWorkspaceId}
                      label="Destination"
                    />
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--muted-foreground)]">
                        Category
                      </label>
                      <select
                        value={categorySelection}
                        onChange={(e) => setCategorySelection(e.target.value)}
                        className={SELECT_CONTROL_CLASS}
                      >
                        {DOCUMENT_CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {c.replaceAll("_", " ")}
                          </option>
                        ))}
                        {wsCustomCategories.map((c) => (
                          <option key={c.id} value={`custom:${c.id}`}>
                            {c.name} (Custom)
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          {err && (
            <p className="rounded-lg bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
              {err}
            </p>
          )}
          {infoMsg && (
            <p className="rounded-lg bg-[var(--surface-subtle)] px-3 py-2 text-xs text-[var(--foreground)]">
              {infoMsg}
            </p>
          )}

          {generatedPdf && (
            <div className="space-y-3 rounded-xl bg-[var(--money-in-bg)]/70 p-3.5">
              <div className="flex items-center gap-2 text-[var(--money-in-text)]">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold">Your PDF is ready</p>
                  <p className="truncate text-[11px] opacity-90">
                    {generatedPdf.file.name}
                    {isSingleExistingPdf
                      ? " · Original PDF"
                      : ` · ${generatedPdf.pageCount} page${generatedPdf.pageCount === 1 ? "" : "s"}`}
                    {generatedPdf.savedDocumentId && !isSingleExistingPdf
                      ? " · Saved to Vault"
                      : ""}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setPreviewOpen((p) => !p)}
                >
                  <Eye className="h-3.5 w-3.5" />
                  {previewOpen ? "Hide Preview" : "Preview PDF"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void handleShareGenerated()}
                >
                  <Share2 className="h-3.5 w-3.5" />
                  Share PDF
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    triggerBrowserFileDownload(
                      generatedPdf.file,
                      generatedPdf.file.name,
                    )
                  }
                >
                  <Download className="h-3.5 w-3.5" />
                  Download PDF
                </Button>
              </div>

              {previewOpen && (
                <div className="overflow-hidden rounded-lg bg-white">
                  <iframe
                    src={generatedPdf.objectUrl}
                    title={generatedPdf.file.name}
                    className="h-[46vh] w-full"
                  />
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <Button type="button" variant="outline" onClick={handleSafeClose}>
              Close
            </Button>
            {!isSingleExistingPdf && (
              <Button
                type="button"
                disabled={working || items.length === 0}
                onClick={() => void handleGenerate()}
              >
                {working ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {progressLabel || "Generating PDF..."}
                  </>
                ) : (
                  <>
                    <FilePlus2 className="h-3.5 w-3.5" />
                    {saveToVault ? "Generate & Save PDF" : "Generate PDF"}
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
