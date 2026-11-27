import * as React from "react";
import Link from "next/link";
import { AlertTriangle, Inbox, RefreshCw } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description: string;
  actionLabel?: string;
  actionHref?: string;
  onAction?: () => void;
  secondaryLabel?: string;
  secondaryHref?: string;
  onSecondaryAction?: () => void;
  className?: string;
}

/**
 * Compact, warm module-specific empty state answering what is missing, why it matters, and next CTA.
 */
export function EmptyState({
  icon,
  title,
  description,
  actionLabel,
  actionHref,
  onAction,
  secondaryLabel,
  secondaryHref,
  onSecondaryAction,
  className,
}: EmptyStateProps) {
  return (
    <Card
      className={cn(
        "border-dashed border-[var(--border-strong)] bg-[var(--surface)]",
        className,
      )}
    >
      <CardContent className="flex flex-col items-center justify-center px-5 py-6 sm:py-7 text-center">
        <div className="mb-2.5 flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--receivable-border)] bg-[var(--receivable-bg)] text-[var(--receivable-text)]">
          {icon ?? <Inbox className="h-4 w-4" strokeWidth={1.75} />}
        </div>
        <h3 className="text-sm font-semibold text-[var(--foreground)]">
          {title}
        </h3>
        <p className="mt-1 max-w-md text-xs leading-relaxed text-[var(--muted-foreground)]">
          {description}
        </p>
        {(actionLabel || secondaryLabel) && (
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            {actionLabel && actionHref ? (
              <Link href={actionHref} className={buttonVariants({ size: "sm" })}>
                {actionLabel}
              </Link>
            ) : (
              actionLabel &&
              onAction && (
                <Button size="sm" onClick={onAction}>
                  {actionLabel}
                </Button>
              )
            )}
            {secondaryLabel && secondaryHref ? (
              <Link
                href={secondaryHref}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                {secondaryLabel}
              </Link>
            ) : (
              secondaryLabel &&
              onSecondaryAction && (
                <Button variant="outline" size="sm" onClick={onSecondaryAction}>
                  {secondaryLabel}
                </Button>
              )
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

interface ErrorStateProps {
  title?: string;
  description?: string;
  onRetry?: () => void;
  className?: string;
}

/**
 * Non-alarming operational error state with recovery action.
 */
export function ErrorState({
  title = "Unable to load workspace data",
  description = "Something interrupted loading this section. No records were modified.",
  onRetry,
  className,
}: ErrorStateProps) {
  return (
    <Card tone="coral" className={className}>
      <CardContent className="flex flex-col items-center justify-center px-6 py-10 text-center">
        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--money-out-border)] bg-[var(--surface)] text-[var(--money-out-text)]">
          <AlertTriangle className="h-5 w-5" strokeWidth={1.75} />
        </div>
        <h3 className="text-sm font-semibold text-[var(--foreground)]">
          {title}
        </h3>
        <p className="mt-1 max-w-md text-xs leading-relaxed text-[var(--muted-foreground)]">
          {description}
        </p>
        {onRetry && (
          <Button
            variant="outline"
            size="sm"
            onClick={onRetry}
            className="mt-4"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Try again
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Lightweight, non-disruptive inline pending state for first-time module loads
 * (replaces full-page multi-card skeleton grids during navigation).
 */
export function InlineRoutePendingState({
  title,
  description,
}: {
  title?: string;
  description?: string;
}) {
  return (
    <div
      className="space-y-4 py-1"
      aria-busy="true"
      aria-label={title ? `Loading ${title}` : "Loading module"}
    >
      <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3.5">
        <div className="space-y-1 min-w-0">
          <div className="text-sm font-semibold text-[var(--foreground)]">
            {title ?? "Opening workspace view…"}
          </div>
          {description && (
            <div className="text-xs text-[var(--muted-foreground)]">
              {description}
            </div>
          )}
        </div>
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--muted-foreground)]">
          <span className="h-1.5 w-1.5 animate-ping rounded-full bg-[var(--sidebar-accent)]" />
          Syncing
        </span>
      </div>
    </div>
  );
}

/**
 * Structural dashboard skeleton preserving exact card layout during loading.
 */
export function DashboardLoadingState() {
  return (
    <div
      className="space-y-5"
      aria-busy="true"
      aria-label="Loading dashboard"
    >
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-5">
        {Array.from({ length: 5 }).map((_, idx) => (
          <Card key={idx} className="p-4">
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="mt-3 h-7 w-32" />
            <Skeleton className="mt-2.5 h-3 w-20" />
          </Card>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="p-5 lg:col-span-2">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="mt-4 h-56 w-full rounded-lg" />
        </Card>
        <Card className="p-5">
          <Skeleton className="h-4 w-32" />
          <div className="mt-4 space-y-3">
            {Array.from({ length: 4 }).map((_, idx) => (
              <Skeleton key={idx} className="h-12 w-full rounded-lg" />
            ))}
          </div>
        </Card>
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {Array.from({ length: 3 }).map((_, idx) => (
          <Card key={idx} className="p-5">
            <Skeleton className="h-4 w-36" />
            <div className="mt-4 space-y-2.5">
              {Array.from({ length: 4 }).map((__, rowIdx) => (
                <Skeleton key={rowIdx} className="h-10 w-full rounded-lg" />
              ))}
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
