"use client";

import * as React from "react";
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  Maximize,
  Minimize,
  PanelLeft,
  RotateCw,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type ZoomMode = "fit-width" | "fit-page" | "actual" | "custom";

type PdfJsModule = typeof import("pdfjs-dist");
type PdfDocumentProxy = Awaited<
  ReturnType<PdfJsModule["getDocument"]>["promise"]
>;

function PdfThumbnailItem({
  pdfDoc,
  pageNumber,
  active,
  onSelect,
}: {
  pdfDoc: PdfDocumentProxy;
  pageNumber: number;
  active: boolean;
  onSelect: (page: number) => void;
}) {
  const containerRef = React.useRef<HTMLButtonElement>(null);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const [rendered, setRendered] = React.useState(false);

  React.useEffect(() => {
    const el = containerRef.current;
    if (!el || rendered) return;

    let cancelled = false;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        observer.disconnect();

        void (async () => {
          try {
            const page = await pdfDoc.getPage(pageNumber);
            if (cancelled || !canvasRef.current) return;
            const viewport = page.getViewport({ scale: 0.24 });
            const canvas = canvasRef.current;
            const ctx = canvas.getContext("2d");
            if (!ctx) return;
            canvas.width = Math.max(1, Math.floor(viewport.width));
            canvas.height = Math.max(1, Math.floor(viewport.height));
            await page.render({
              canvas,
              canvasContext: ctx,
              viewport,
            }).promise;
            if (!cancelled) setRendered(true);
          } catch {
            // Ignore thumbnail render cancellation on unmount
          }
        })();
      },
      { rootMargin: "120px" },
    );

    observer.observe(el);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [pdfDoc, pageNumber, rendered]);

  return (
    <button
      ref={containerRef}
      type="button"
      onClick={() => onSelect(pageNumber)}
      className={cn(
        "flex w-full flex-col items-center gap-1 rounded-xl p-2 transition-colors cursor-pointer",
        active
          ? "bg-[var(--primary)]/12 ring-1 ring-[var(--primary)]"
          : "hover:bg-[var(--surface)]",
      )}
    >
      <div className="flex min-h-[96px] w-full items-center justify-center overflow-hidden rounded-md bg-white shadow-2xs">
        <canvas ref={canvasRef} className="max-w-full h-auto" />
      </div>
      <span className="text-[11px] font-medium text-[var(--muted-foreground)]">
        Page {pageNumber}
      </span>
    </button>
  );
}

export function PdfJsViewer({
  src,
  title,
  onDownload,
}: {
  src: string;
  title: string;
  onDownload?: () => void;
}) {
  const rootRef = React.useRef<HTMLDivElement>(null);
  const stageRef = React.useRef<HTMLDivElement>(null);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);

  const [pdfDoc, setPdfDoc] = React.useState<PdfDocumentProxy | null>(null);
  const [numPages, setNumPages] = React.useState(0);
  const [currentPage, setCurrentPage] = React.useState(1);
  const [pageInput, setPageInput] = React.useState("1");

  const [zoomMode, setZoomMode] = React.useState<ZoomMode>("fit-width");
  const [customScale, setCustomScale] = React.useState(1);
  const [effectiveScale, setEffectiveScale] = React.useState(1);
  const [rotation, setRotation] = React.useState(0);
  const [showThumbnails, setShowThumbnails] = React.useState(true);
  const [isFullscreen, setIsFullscreen] = React.useState(false);

  const [loadingDoc, setLoadingDoc] = React.useState(true);
  const [renderingPage, setRenderingPage] = React.useState(false);
  const [docError, setDocError] = React.useState<string | null>(null);
  const [stageSize, setStageSize] = React.useState({ width: 0, height: 0 });

  // Measure viewing stage for Fit-to-Width / Fit-to-Page
  React.useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      setStageSize({ width: rect.width, height: rect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Track fullscreen changes
  React.useEffect(() => {
    function onFsChange() {
      setIsFullscreen(Boolean(document.fullscreenElement));
    }
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  // Load PDF document via PDF.js with local worker + range streaming
  React.useEffect(() => {
    let cancelled = false;
    let loadedDoc: PdfDocumentProxy | null = null;
    let loadingTask: ReturnType<PdfJsModule["getDocument"]> | null = null;

    void (async () => {
      try {
        const pdfjsLib = await import("pdfjs-dist");
        pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

        loadingTask = pdfjsLib.getDocument({
          url: src,
          withCredentials: true,
          disableAutoFetch: true,
          disableStream: false,
          rangeChunkSize: 65536,
        });

        const doc = await loadingTask.promise;
        if (cancelled) {
          await doc.cleanup();
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        setNumPages(doc.numPages);
      } catch (err) {
        if (!cancelled) {
          setDocError(
            err instanceof Error
              ? err.message
              : "Unable to load PDF preview.",
          );
        }
      } finally {
        if (!cancelled) setLoadingDoc(false);
      }
    })();

    return () => {
      cancelled = true;
      void loadingTask?.destroy();
      void loadedDoc?.cleanup();
    };
  }, [src]);

  // Render active page onto canvas lazily
  React.useEffect(() => {
    if (!pdfDoc || !canvasRef.current) return;

    let cancelled = false;
    let activeRenderTask: { cancel: () => void; promise: Promise<void> } | null =
      null;

    void (async () => {
      try {
        const page = await pdfDoc.getPage(currentPage);
        if (cancelled || !canvasRef.current) return;
        setRenderingPage(true);

        const baseViewport = page.getViewport({ scale: 1, rotation });
        const availW = Math.max(240, stageSize.width - 24);
        const availH = Math.max(240, stageSize.height - 24);

        let scale = customScale;
        if (zoomMode === "fit-width") {
          scale = Math.max(0.4, Math.min(3, availW / baseViewport.width));
        } else if (zoomMode === "fit-page") {
          scale = Math.max(
            0.3,
            Math.min(
              3,
              Math.min(
                availW / baseViewport.width,
                availH / baseViewport.height,
              ),
            ),
          );
        } else if (zoomMode === "actual") {
          scale = 1;
        }

        if (!cancelled) setEffectiveScale(scale);

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale, rotation });
        const canvas = canvasRef.current;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
        canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        const task = page.render({
          canvas,
          canvasContext: ctx,
          viewport,
        });
        activeRenderTask = task;
        await task.promise;
      } catch {
        // Ignore cancelled render tasks during rapid zoom/page switch
      } finally {
        if (!cancelled) setRenderingPage(false);
      }
    })();

    return () => {
      cancelled = true;
      activeRenderTask?.cancel();
    };
  }, [pdfDoc, currentPage, zoomMode, customScale, rotation, stageSize]);

  function goToPage(next: number) {
    if (numPages <= 0) return;
    const clamped = Math.max(1, Math.min(numPages, next));
    setCurrentPage(clamped);
    setPageInput(String(clamped));
  }

  function handleZoomDelta(delta: number) {
    const base = zoomMode === "custom" ? customScale : effectiveScale;
    const next = Math.max(0.4, Math.min(3, Math.round((base + delta) * 100) / 100));
    setZoomMode("custom");
    setCustomScale(next);
  }

  async function toggleFullscreen() {
    const el = rootRef.current;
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
    <div
      ref={rootRef}
      className="flex h-full min-h-0 flex-col bg-[var(--surface-subtle)]/80"
    >
      {/* PDF Controls Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 bg-[var(--surface)]/95 px-2.5 py-1.5 text-xs">
        {/* Left: Thumbnail toggle + Page Navigation */}
        <div className="flex items-center gap-1">
          {numPages > 1 && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="hidden h-7 w-7 md:inline-flex"
              onClick={() => setShowThumbnails((s) => !s)}
              title="Toggle page thumbnails"
            >
              <PanelLeft className="h-3.5 w-3.5" />
            </Button>
          )}
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="h-7 w-7"
            disabled={currentPage <= 1 || numPages === 0}
            onClick={() => goToPage(currentPage - 1)}
            title="Previous page"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const parsed = Number.parseInt(pageInput, 10);
              if (!Number.isNaN(parsed)) goToPage(parsed);
            }}
            className="flex items-center gap-1"
          >
            <input
              type="text"
              inputMode="numeric"
              aria-label="Current page"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onBlur={() => {
                const parsed = Number.parseInt(pageInput, 10);
                if (!Number.isNaN(parsed)) goToPage(parsed);
                else setPageInput(String(currentPage));
              }}
              className="h-7 w-10 rounded-md bg-[var(--surface-subtle)] text-center text-xs font-medium text-[var(--foreground)]"
            />
            <span className="text-[11px] text-[var(--muted-foreground)]">
              / {numPages || "—"}
            </span>
          </form>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="h-7 w-7"
            disabled={currentPage >= numPages || numPages === 0}
            onClick={() => goToPage(currentPage + 1)}
            title="Next page"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>

        {/* Center/Right: Zoom, Fit, Rotate, Fullscreen */}
        <div className="flex flex-wrap items-center gap-1">
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="h-7 w-7"
            onClick={() => handleZoomDelta(-0.2)}
            title="Zoom out"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </Button>
          <span className="min-w-[40px] text-center text-[11px] font-medium text-[var(--foreground)]">
            {Math.round(effectiveScale * 100)}%
          </span>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="h-7 w-7"
            onClick={() => handleZoomDelta(0.2)}
            title="Zoom in"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </Button>

          <button
            type="button"
            onClick={() => setZoomMode("fit-width")}
            className={cn(
              "rounded-md px-2 py-1 text-[11px] font-medium cursor-pointer",
              zoomMode === "fit-width"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)]",
            )}
          >
            Fit Width
          </button>
          <button
            type="button"
            onClick={() => setZoomMode("fit-page")}
            className={cn(
              "hidden rounded-md px-2 py-1 text-[11px] font-medium sm:inline-block cursor-pointer",
              zoomMode === "fit-page"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)]",
            )}
          >
            Fit Page
          </button>
          <button
            type="button"
            onClick={() => setZoomMode("actual")}
            className={cn(
              "hidden rounded-md px-2 py-1 text-[11px] font-medium md:inline-block cursor-pointer",
              zoomMode === "actual"
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "text-[var(--muted-foreground)] hover:bg-[var(--surface-subtle)]",
            )}
          >
            100%
          </button>

          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="h-7 w-7"
            onClick={() => setRotation((r) => (r + 90) % 360)}
            title="Rotate 90°"
          >
            <RotateCw className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="h-7 w-7"
            onClick={() => void toggleFullscreen()}
            title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
          >
            {isFullscreen ? (
              <Minimize className="h-3.5 w-3.5" />
            ) : (
              <Maximize className="h-3.5 w-3.5" />
            )}
          </Button>
        </div>
      </div>

      {/* Main Viewer Body: Optional Thumbnail Sidebar + Canvas Stage */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {pdfDoc && numPages > 1 && showThumbnails && (
          <aside className="hidden w-36 shrink-0 space-y-2 overflow-y-auto bg-[var(--surface-subtle)] p-2 md:block">
            {Array.from({ length: numPages }, (_, i) => i + 1).map((pg) => (
              <PdfThumbnailItem
                key={pg}
                pdfDoc={pdfDoc}
                pageNumber={pg}
                active={pg === currentPage}
                onSelect={goToPage}
              />
            ))}
          </aside>
        )}

        <div
          ref={stageRef}
          className="relative flex min-h-0 flex-1 items-start justify-center overflow-auto p-2 sm:p-4"
        >
          {loadingDoc ? (
            <div className="flex h-full min-h-[280px] flex-col items-center justify-center gap-2 text-xs text-[var(--muted-foreground)]">
              <Loader2 className="h-6 w-6 animate-spin text-[var(--primary)]" />
              <span>Loading PDF ({title})...</span>
            </div>
          ) : docError ? (
            <div className="flex h-full min-h-[280px] flex-col items-center justify-center gap-3 px-4 text-center">
              <p className="text-xs font-medium text-[var(--money-out-text)]">
                {docError}
              </p>
              {onDownload && (
                <Button type="button" size="sm" onClick={onDownload}>
                  Download PDF
                </Button>
              )}
            </div>
          ) : (
            <div className="relative flex flex-col items-center">
              {renderingPage && (
                <div className="pointer-events-none absolute right-2 top-2 z-10 rounded-full bg-[var(--surface)]/90 p-1.5 shadow-xs">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--primary)]" />
                </div>
              )}
              <canvas
                ref={canvasRef}
                className="rounded-md bg-white shadow-sm"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
