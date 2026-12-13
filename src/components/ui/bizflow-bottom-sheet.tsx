"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import {
  acquireBodyScrollLock,
  getTopOverlayId,
  isBizFlowOverlayTarget,
  pushOverlay,
} from "@/lib/mobile/overlay-stack";
import { cn } from "@/lib/utils";

export interface BizFlowBottomSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  ariaLabel?: string;
  closeAriaLabel?: string;
  overlayId?: string;
  sheetDataAttr?: string;
  maxHeightClassName?: string;
  fixedSubheader?: React.ReactNode;
  fixedFooter?: React.ReactNode;
  scrollContainerDataAttr?: string;
  scrollContainerClassName?: string;
  children: React.ReactNode;
}

/**
 * Shared BizFlow mobile-first bottom sheet / modal system.
 * - Portal-mounted to document.body with pointer-events-auto so parent Radix Dialog
 *   body locks never freeze clicks or taps.
 * - Registers on the shared overlay stack so Escape & Android Back dismiss only the
 *   topmost active sheet.
 * - Shields focusin from Radix FocusScope so search inputs remain responsive.
 * - Adapts max-height to window.visualViewport when the Android keyboard opens.
 */
export function BizFlowBottomSheet({
  open,
  onClose,
  title,
  subtitle,
  ariaLabel,
  closeAriaLabel = "Close",
  overlayId,
  sheetDataAttr,
  maxHeightClassName = "max-h-[86dvh]",
  fixedSubheader,
  fixedFooter,
  scrollContainerDataAttr,
  scrollContainerClassName,
  children,
}: BizFlowBottomSheetProps) {
  const generatedId = React.useId();
  const resolvedOverlayId = overlayId ?? `bizflow-sheet-${generatedId}`;
  const [viewportHeight, setViewportHeight] = React.useState<number | null>(
    null,
  );
  const onCloseRef = React.useRef(onClose);
  React.useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  React.useEffect(() => {
    if (!open || typeof document === "undefined") return;

    const releaseScrollLock = acquireBodyScrollLock();
    const popOverlay = pushOverlay(
      resolvedOverlayId,
      () => onCloseRef.current(),
      title,
    );

    const updateViewport = () => {
      const nextRaw = window.visualViewport?.height ?? window.innerHeight;
      if (!Number.isFinite(nextRaw) || nextRaw <= 0) return;
      const next = Math.round(nextRaw);
      setViewportHeight((prev) => (prev === next ? prev : next));
    };
    updateViewport();
    window.visualViewport?.addEventListener("resize", updateViewport);

    // Prevent Radix Dialog FocusScope on `document` from stealing focus out of
    // inputs or buttons inside this portaled sheet (must guard both focusin & focusout).
    const handleBodyFocusIn = (ev: FocusEvent) => {
      if (isBizFlowOverlayTarget(ev.target)) {
        ev.stopPropagation();
      }
    };
    const handleBodyFocusOut = (ev: FocusEvent) => {
      if (
        isBizFlowOverlayTarget(ev.target) ||
        isBizFlowOverlayTarget(ev.relatedTarget)
      ) {
        ev.stopPropagation();
      }
    };
    document.body.addEventListener("focusin", handleBodyFocusIn);
    document.body.addEventListener("focusout", handleBodyFocusOut);

    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && getTopOverlayId() === resolvedOverlayId) {
        ev.preventDefault();
        ev.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);

    return () => {
      popOverlay();
      releaseScrollLock();
      window.visualViewport?.removeEventListener("resize", updateViewport);
      document.body.removeEventListener("focusin", handleBodyFocusIn);
      document.body.removeEventListener("focusout", handleBodyFocusOut);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open, resolvedOverlayId, title]);

  if (!open || typeof document === "undefined") return null;

  const sheetExtraProps: Record<string, string> = {};
  if (sheetDataAttr) {
    sheetExtraProps[sheetDataAttr] = "true";
  }
  const scrollExtraProps: Record<string, string> = {};
  if (scrollContainerDataAttr) {
    scrollExtraProps[scrollContainerDataAttr] = "true";
  }

  return createPortal(
    <div
      data-bizflow-overlay="true"
      className="pointer-events-auto fixed inset-0 z-[120] flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-[1px] pt-[env(safe-area-inset-top,0px)]"
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel ?? title}
      onPointerDown={(e) => {
        e.stopPropagation();
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) {
          onCloseRef.current();
        }
      }}
    >
      <div
        {...sheetExtraProps}
        style={
          viewportHeight
            ? { maxHeight: `${Math.max(300, viewportHeight - 20)}px` }
            : undefined
        }
        onClick={(e) => e.stopPropagation()}
        className={cn(
          "pointer-events-auto flex w-full max-w-md flex-col overflow-hidden rounded-t-3xl sm:rounded-2xl border border-[#e5ded2] bg-[#faf7f2] shadow-2xl",
          maxHeightClassName,
        )}
      >
        {/* Fixed Header */}
        <div className="shrink-0 flex items-center justify-between border-b border-[#e8e1d5] px-4 py-3">
          <div className="min-w-0 pr-2">
            <h3 className="truncate text-sm font-bold text-[#191a17]">
              {title}
            </h3>
            {subtitle && (
              <p className="truncate text-[11px] text-[#7c7569]">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            aria-label={closeAriaLabel}
            onClick={() => onCloseRef.current()}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#e5ded2] bg-white text-[#5c574d] hover:bg-[#f5f0e8] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Optional Fixed Tabs / Search Subheader */}
        {fixedSubheader && <div className="shrink-0">{fixedSubheader}</div>}

        {/* Independently Scrollable Body */}
        <div
          {...scrollExtraProps}
          className={cn(
            "min-h-0 flex-1 overflow-y-auto overscroll-y-contain",
            scrollContainerClassName,
          )}
        >
          {children}
        </div>

        {/* Optional Fixed Footer */}
        {fixedFooter && <div className="shrink-0">{fixedFooter}</div>}
      </div>
    </div>,
    document.body,
  );
}
