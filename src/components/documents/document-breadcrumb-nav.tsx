"use client";

import * as React from "react";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface BreadcrumbSegment {
  label: string;
  onClick?: () => void;
}

/**
 * Shared universal Back button + responsive breadcrumb trail for every
 * Documents & Files vault, directory, collection, and nested folder.
 */
export function DocumentBreadcrumbNav({
  onBack,
  backLabel = "Back",
  segments,
  actions,
}: {
  onBack?: () => void;
  backLabel?: string;
  segments: BreadcrumbSegment[];
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-xs">
        {onBack && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onBack}
            className="mr-1 h-7 shrink-0 px-2.5 text-xs"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {backLabel}
          </Button>
        )}
        <nav
          aria-label="Breadcrumb"
          className="flex min-w-0 flex-wrap items-center gap-1"
        >
          {segments.map((seg, idx) => {
            const isLast = idx === segments.length - 1;
            return (
              <React.Fragment key={`${seg.label}-${idx}`}>
                {idx > 0 && (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
                )}
                {isLast || !seg.onClick ? (
                  <span
                    className={cn(
                      "max-w-[160px] truncate sm:max-w-[260px]",
                      isLast
                        ? "font-semibold text-[var(--foreground)]"
                        : "font-medium text-[var(--muted-foreground)]",
                    )}
                    title={seg.label}
                  >
                    {seg.label}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={seg.onClick}
                    title={seg.label}
                    className="max-w-[140px] truncate font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:underline cursor-pointer sm:max-w-[220px]"
                  >
                    {seg.label}
                  </button>
                )}
              </React.Fragment>
            );
          })}
        </nav>
      </div>
      {actions && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {actions}
        </div>
      )}
    </div>
  );
}

