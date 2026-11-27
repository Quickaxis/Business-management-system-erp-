"use client";

import { useRouter } from "next/navigation";
import { AlertTriangle, Database, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

export function SchemaPendingNotice({
  moduleName,
  schemaPending = true,
  errorMessage,
  onRetry,
}: {
  moduleName: string;
  schemaPending?: boolean;
  errorMessage?: string | null;
  onRetry?: () => void;
}) {
  const router = useRouter();
  const handleRetry = onRetry ?? (() => router.refresh());
  const isDbError = !schemaPending && Boolean(errorMessage);

  return (
    <div
      role="alert"
      className={
        isDbError
          ? "flex flex-wrap items-start justify-between gap-3 rounded-[14px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-4 py-3 text-xs text-[var(--money-out-text)]"
          : "flex flex-wrap items-start justify-between gap-3 rounded-[14px] border border-[var(--pending-border)] bg-[var(--pending-bg)] px-4 py-3 text-xs text-[var(--pending-text)]"
      }
    >
      <div className="flex items-start gap-3 min-w-0 flex-1">
        {isDbError ? (
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        ) : (
          <Database className="mt-0.5 h-4 w-4 shrink-0 text-[var(--pending-accent)]" />
        )}
        <div className="space-y-0.5 min-w-0">
          <div className="font-semibold text-[var(--foreground)]">
            {isDbError
              ? `${moduleName} could not load live records`
              : `${moduleName} database connection is unavailable`}
          </div>
          <p className="leading-relaxed break-words">
            {errorMessage
              ? `${errorMessage} No existing records were deleted.`
              : "We could not load live records for this section right now. Refresh the page or check your database status if the problem persists."}
          </p>
        </div>
      </div>

      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={handleRetry}
        className="shrink-0 bg-[var(--surface)]"
      >
        <RefreshCw className="h-3.5 w-3.5" />
        Retry
      </Button>
    </div>
  );
}
