"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  Mic,
  RotateCcw,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  formatLeadCaptureJobSummary,
  getLeadCaptureJobDisplayState,
  sanitizeLeadCaptureJobErrorMessage,
  type LeadCaptureJobRecord,
} from "@/lib/leads/lead-capture-types";

export function shouldPollLeadCaptureJobs(
  jobs: Pick<LeadCaptureJobRecord, "status">[],
): boolean {
  return jobs.some((j) => j.status === "queued" || j.status === "processing");
}

export function detectNewlyCompletedLeadJobIds(
  previouslyActiveIds: Set<string>,
  nextJobs: Pick<LeadCaptureJobRecord, "id" | "status">[],
): string[] {
  const completed: string[] = [];
  for (const job of nextJobs) {
    if (job.status === "completed" && previouslyActiveIds.has(job.id)) {
      completed.push(job.id);
    }
  }
  return completed;
}

export function LeadCaptureJobsBanner({
  workspaceId,
  onLeadCompleted,
}: {
  workspaceId?: string;
  onLeadCompleted: () => void;
}) {
  const [jobs, setJobs] = React.useState<LeadCaptureJobRecord[]>([]);
  const [retryingId, setRetryingId] = React.useState<string | null>(null);
  const activeIdsRef = React.useRef<Set<string>>(new Set());
  const mountedRef = React.useRef(true);

  const loadJobs = React.useCallback(async () => {
    const qs = workspaceId
      ? `?workspaceId=${encodeURIComponent(workspaceId)}&limit=8`
      : "?limit=8";
    try {
      const res = await fetch(`/api/leads/capture-jobs${qs}`, {
        cache: "no-store",
      });
      if (!res.ok || !mountedRef.current) return;
      const json = (await res.json()) as {
        ok?: boolean;
        jobs?: LeadCaptureJobRecord[];
      };
      if (!json.ok || !Array.isArray(json.jobs) || !mountedRef.current) return;

      const newlyCompleted = detectNewlyCompletedLeadJobIds(
        activeIdsRef.current,
        json.jobs,
      );

      activeIdsRef.current = new Set(
        json.jobs
          .filter((j) => j.status === "queued" || j.status === "processing")
          .map((j) => j.id),
      );

      setJobs(json.jobs);

      if (newlyCompleted.length > 0) {
        onLeadCompleted();
      }
    } catch {
      // Ignore transient polling failures
    }
  }, [workspaceId, onLeadCompleted]);

  React.useEffect(() => {
    mountedRef.current = true;
    const timer = setTimeout(() => {
      void loadJobs();
    }, 0);

    const handleRecordMutated = (ev: Event) => {
      const detail = (ev as CustomEvent<{ type?: string }>).detail;
      if (detail?.type === "lead") {
        void loadJobs();
      }
    };
    window.addEventListener("business-os:record-mutated", handleRecordMutated);

    return () => {
      mountedRef.current = false;
      clearTimeout(timer);
      window.removeEventListener(
        "business-os:record-mutated",
        handleRecordMutated,
      );
    };
  }, [loadJobs]);

  const pollingActive = shouldPollLeadCaptureJobs(jobs);

  React.useEffect(() => {
    if (!pollingActive) return;
    const intervalId = setInterval(() => {
      void loadJobs();
    }, 5_000);
    return () => clearInterval(intervalId);
  }, [pollingActive, loadJobs]);

  async function handleRetry(jobId: string) {
    setRetryingId(jobId);
    try {
      const res = await fetch(`/api/leads/capture-jobs/${jobId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "retry" }),
      });
      if (res.ok) {
        await loadJobs();
      }
    } finally {
      if (mountedRef.current) {
        setRetryingId(null);
      }
    }
  }

  const visibleJobs = jobs.filter(
    (j) =>
      j.status === "queued" ||
      j.status === "processing" ||
      j.status === "failed",
  );

  if (visibleJobs.length === 0) {
    return null;
  }

  return (
    <div className="space-y-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 shadow-2xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
          <Mic className="h-3.5 w-3.5 text-[var(--primary)]" />
          AI Voice Lead Processing
        </div>
        {pollingActive && (
          <span className="inline-flex items-center gap-1 text-[11px] text-[var(--muted-foreground)]">
            <Loader2 className="h-3 w-3 animate-spin" />
            Checking status…
          </span>
        )}
      </div>

      <div className="space-y-1.5">
        {visibleJobs.slice(0, 4).map((job) => {
          const display = getLeadCaptureJobDisplayState(job);
          const safeError = sanitizeLeadCaptureJobErrorMessage(job);
          const isActiveProcessing =
            display.state === "transcribing" || display.state === "extracting";
          const isWaiting =
            display.state === "uploaded" ||
            display.state === "queued" ||
            display.state === "retry_scheduled";
          return (
            <div
              key={job.id}
              className="flex flex-col gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 text-xs sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant={
                      display.state === "completed"
                        ? "positive"
                        : display.state === "failed"
                          ? "negative"
                          : "outline"
                    }
                    className="gap-1"
                  >
                    {isActiveProcessing && (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    )}
                    {isWaiting && <Clock className="h-3 w-3" />}
                    {display.state === "completed" && (
                      <CheckCircle2 className="h-3 w-3" />
                    )}
                    {display.state === "failed" && (
                      <AlertCircle className="h-3 w-3" />
                    )}
                    {display.label}
                  </Badge>
                  <span className="truncate font-medium text-[var(--foreground)]">
                    {formatLeadCaptureJobSummary(job)}
                  </span>
                </div>
                {safeError &&
                  (display.state === "retry_scheduled" ||
                    display.state === "failed") && (
                    <p className="text-[11px] text-[var(--muted-foreground)]">
                      {safeError}
                    </p>
                  )}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {job.status === "completed" && job.leadId && (
                  <Link
                    href={`/leads/${job.leadId}`}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--primary)] hover:bg-[var(--surface-subtle)]"
                  >
                    Open Lead
                    <ExternalLink className="h-3 w-3" />
                  </Link>
                )}
                {job.status === "failed" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={retryingId === job.id}
                    onClick={() => handleRetry(job.id)}
                  >
                    {retryingId === job.id ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <RotateCcw className="h-3 w-3" />
                    )}
                    Retry
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
