"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileText,
  Loader2,
  RefreshCw,
  RotateCcw,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { recordTransactionAction } from "@/lib/actions/business-actions";
import { getSafeClientActionError } from "@/lib/actions/action-error-utils";
import { invalidateModulesForDomain } from "@/lib/cache/module-data-cache";
import { combineIstDateAndTime } from "@/lib/date/payment-datetime";
import { toPaise } from "@/lib/finance/financial-rules";
import {
  formatScanJobSummary,
  type PaymentScanJobRecord,
} from "@/lib/money/scan-jobs-types";
import { buildAiReviewDefaults } from "@/lib/money/scan-payment-schema";
import { PAYMENT_METHODS } from "@/lib/validation/business-constants";
import type { PaymentMethod } from "@/types/workspace";

export function ScanJobsHistory({
  workspaceId,
  refreshTrigger = 0,
  compact = false,
  onJobSaved,
  onNavigate,
}: {
  workspaceId?: string;
  refreshTrigger?: number;
  compact?: boolean;
  onJobSaved?: (workspaceId: string) => void;
  onNavigate?: () => void;
}) {
  const router = useRouter();
  const [jobs, setJobs] = React.useState<PaymentScanJobRecord[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [fetchError, setFetchError] = React.useState<string | null>(null);
  const [reviewingJob, setReviewingJob] =
    React.useState<PaymentScanJobRecord | null>(null);
  const [revDirection, setRevDirection] = React.useState<"in" | "out">("out");
  const [revAmount, setRevAmount] = React.useState("");
  const [revParty, setRevParty] = React.useState("");
  const [revRef, setRevRef] = React.useState("");
  const [revDate, setRevDate] = React.useState("");
  const [revMethod, setRevMethod] = React.useState<PaymentMethod>("upi");
  const [revDesc, setRevDesc] = React.useState("");
  const [revStatus, setRevStatus] = React.useState<"recorded" | "pending">(
    "recorded",
  );
  const [savingReview, setSavingReview] = React.useState(false);
  const [reviewError, setReviewError] = React.useState<string | null>(null);
  const [retryingId, setRetryingId] = React.useState<string | null>(null);

  const fetchJobs = React.useCallback(
    async (isManual = false) => {
      if (isManual) {
        setRefreshing(true);
        setFetchError(null);
      }
      try {
        const qs = workspaceId
          ? `?workspaceId=${encodeURIComponent(workspaceId)}`
          : "";
        const res = await fetch(`/api/money/scan-jobs${qs}`, {
          cache: "no-store",
        });
        if (!res.ok) {
          if (isManual) {
            const errJson = (await res.json().catch(() => null)) as {
              error?: string;
            } | null;
            setFetchError(
              errJson?.error ?? `Unable to refresh scan jobs (HTTP ${res.status}).`,
            );
          }
          return;
        }
        const json = (await res.json()) as { jobs?: PaymentScanJobRecord[] };
        if (Array.isArray(json.jobs)) {
          setJobs(json.jobs);
          setFetchError(null);
        }
      } catch {
        if (isManual) {
          setFetchError("Network error while refreshing scan jobs. Check your connection.");
        }
      } finally {
        setLoading(false);
        if (isManual) setRefreshing(false);
      }
    },
    [workspaceId],
  );

  React.useEffect(() => {
    let cancelled = false;
    const qs = workspaceId
      ? `?workspaceId=${encodeURIComponent(workspaceId)}`
      : "";
    fetch(`/api/money/scan-jobs${qs}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { jobs?: PaymentScanJobRecord[] } | null) => {
        if (!cancelled && Array.isArray(json?.jobs)) {
          setJobs(json.jobs);
        }
      })
      .catch(() => {
        // Ignore transient network errors
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, refreshTrigger]);

  const hasActiveJobs = jobs.some(
    (j) => j.status === "queued" || j.status === "processing",
  );

  React.useEffect(() => {
    if (!hasActiveJobs) return;
    const timer = setInterval(() => {
      void fetchJobs();
    }, 4000);
    return () => clearInterval(timer);
  }, [hasActiveJobs, fetchJobs]);

  React.useEffect(() => {
    function onVisible() {
      if (document.visibilityState === "visible") {
        void fetchJobs();
      }
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [fetchJobs]);

  function openReview(job: PaymentScanJobRecord) {
    const ext = job.extractedPayload?.extraction;
    if (!ext) return;
    const defaults = buildAiReviewDefaults(ext);
    setReviewingJob(job);
    setRevDirection(defaults.direction);
    setRevAmount(defaults.amountInrInput);
    setRevParty(defaults.counterpartyName);
    setRevRef(defaults.referenceNumber);
    setRevDate(defaults.transactionDate);
    setRevMethod(defaults.paymentMethod);
    setRevDesc(defaults.description);
    setRevStatus(defaults.status);
    setReviewError(null);
  }

  async function handleSaveReview(e: React.FormEvent) {
    e.preventDefault();
    if (!reviewingJob || savingReview) return;
    const parsedAmt = Number(revAmount);
    if (!Number.isFinite(parsedAmt) || parsedAmt <= 0 || toPaise(parsedAmt) <= 0) {
      setReviewError("Enter a valid positive amount.");
      return;
    }

    setSavingReview(true);
    setReviewError(null);
    try {
      const ext = reviewingJob.extractedPayload?.extraction;
      const structuredDate = combineIstDateAndTime(
        revDate,
        ext?.transaction_time,
      );

      const res = await recordTransactionAction({
        workspaceId: reviewingJob.workspaceId,
        direction: revDirection,
        newPersonName: revParty.trim() || null,
        amount: parsedAmt,
        transactionDate: structuredDate,
        purpose:
          revDesc.trim() ||
          (revParty.trim()
            ? `${revDirection === "in" ? "Received from" : "Paid to"} ${revParty.trim()}`
            : revDirection === "in"
              ? "Payment Received"
              : "Payment Paid"),
        category: revDirection === "in" ? "Customer Payment" : "Vendor Payment",
        paymentMethod: revMethod,
        referenceNumber: revRef.trim() || null,
        status:
          revStatus === "pending"
            ? "pending"
            : reviewingJob.documentId
              ? "proof_attached"
              : "recorded",
        notes:
          [
            reviewingJob.extractedPayload?.ownAccountNote,
            ext?.payment_application ? `App: ${ext.payment_application}` : "",
            ext?.bank_name ? `Bank: ${ext.bank_name}` : "",
          ]
            .filter(Boolean)
            .join(" · ") || null,
      });

      if (res.status !== "success" || !res.data?.id) {
        setReviewError(res.message ?? "Unable to save transaction.");
        return;
      }

      await fetch(`/api/money/scan-jobs/${encodeURIComponent(reviewingJob.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "mark_saved",
          transactionId: res.data.id,
        }),
      });

      invalidateModulesForDomain("transaction");
      invalidateModulesForDomain("document");
      onJobSaved?.(reviewingJob.workspaceId);
      setReviewingJob(null);
      await fetchJobs();
      router.refresh();
    } catch (err) {
      setReviewError(
        getSafeClientActionError(err, "Unable to save reviewed payment.")
          .message,
      );
    } finally {
      setSavingReview(false);
    }
  }

  async function handleRetry(jobId: string) {
    if (retryingId) return;
    setRetryingId(jobId);
    try {
      await fetch(`/api/money/scan-jobs/${encodeURIComponent(jobId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "retry" }),
      });
      await fetchJobs();
    } finally {
      setRetryingId(null);
    }
  }

  if (loading || jobs.length === 0) return null;

  const displayedJobs = compact ? jobs.slice(0, 4) : jobs.slice(0, 8);

  return (
    <div className="space-y-2.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold text-[var(--foreground)]">
          <span>Background AI Payment Scans</span>
          {hasActiveJobs && (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--primary)]" />
          )}
        </div>
        <button
          type="button"
          disabled={refreshing}
          onClick={() => void fetchJobs(true)}
          className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)] disabled:opacity-60 cursor-pointer"
        >
          <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
          {refreshing ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      {fetchError && (
        <div className="rounded-lg border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-2.5 py-1.5 text-[11px] text-[var(--money-out-text)]">
          {fetchError}
        </div>
      )}

      {reviewingJob && (
        <form
          onSubmit={handleSaveReview}
          className="space-y-3 rounded-xl border border-[var(--pending-border)] bg-[var(--pending-bg)]/45 p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[var(--foreground)]">
              Review Extracted Payment ({reviewingJob.fileName})
            </span>
            <button
              type="button"
              onClick={() => setReviewingJob(null)}
              className="text-[11px] text-[var(--muted-foreground)] hover:underline cursor-pointer"
            >
              Cancel
            </button>
          </div>
          {reviewingJob.extractedPayload?.reviewReasons?.length ? (
            <ul className="list-disc pl-4 text-[11px] text-[var(--pending-text)]">
              {reviewingJob.extractedPayload.reviewReasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          ) : null}

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium">
                Direction
              </label>
              <select
                value={revDirection}
                onChange={(e) =>
                  setRevDirection(e.target.value as "in" | "out")
                }
                className="h-8 w-full rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-2 text-xs"
              >
                <option value="in">Money In (Received)</option>
                <option value="out">Money Out (Paid)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium">
                Amount (₹)
              </label>
              <Input
                type="number"
                step="0.01"
                value={revAmount}
                onChange={(e) => setRevAmount(e.target.value)}
                required
                className="h-8 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium">
                {revDirection === "in" ? "Paid by" : "Paid to"}
              </label>
              <Input
                value={revParty}
                onChange={(e) => setRevParty(e.target.value)}
                className="h-8 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium">
                UTR / Reference
              </label>
              <Input
                value={revRef}
                onChange={(e) => setRevRef(e.target.value)}
                className="h-8 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium">Date</label>
              <Input
                type="date"
                value={revDate}
                onChange={(e) => setRevDate(e.target.value)}
                className="h-8 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium">
                Method
              </label>
              <select
                value={revMethod}
                onChange={(e) => setRevMethod(e.target.value as PaymentMethod)}
                className="h-8 w-full rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-2 text-xs uppercase"
              >
                {PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {m.replace(/_/g, " ").toUpperCase()}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium">
                Description
              </label>
              <Input
                value={revDesc}
                onChange={(e) => setRevDesc(e.target.value)}
                className="h-8 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium">
                Status
              </label>
              <select
                value={revStatus}
                onChange={(e) =>
                  setRevStatus(e.target.value as "recorded" | "pending")
                }
                className="h-8 w-full rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-2 text-xs"
              >
                <option value="pending">Pending</option>
                <option value="recorded">Completed / Recorded</option>
              </select>
            </div>
          </div>

          {reviewError && (
            <p className="text-[11px] text-[var(--money-out-text)]">
              {reviewError}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <Button type="submit" size="sm" disabled={savingReview}>
              {savingReview && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              )}
              Confirm &amp; Save
            </Button>
          </div>
        </form>
      )}

      <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)]">
        {displayedJobs.map((job) => (
          <div
            key={job.id}
            className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-start gap-1.5">
                {job.status === "saved" ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--money-in-accent)]" />
                ) : job.status === "needs_review" ? (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--pending-text)]" />
                ) : job.status === "failed" ? (
                  <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--money-out-text)]" />
                ) : (
                  <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--primary)]" />
                )}
                <span className="min-w-0 flex-1 text-xs font-medium leading-snug text-[var(--foreground)]">
                  {formatScanJobSummary(job)}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 pl-5 text-[10px] text-[var(--muted-foreground)]">
                <Badge
                  variant={
                    job.status === "saved"
                      ? "positive"
                      : job.status === "needs_review"
                        ? "warning"
                        : job.status === "failed"
                          ? "negative"
                          : "info"
                  }
                  className="text-[10px]"
                >
                  {job.status === "saved"
                    ? "Recorded"
                    : job.status === "needs_review"
                      ? "Needs Review"
                      : job.status === "failed"
                        ? "Failed"
                        : "Processing"}
                </Badge>
                <span className="truncate">
                  {job.fileName} · Job #{job.id.slice(0, 8).toUpperCase()}
                </span>
              </div>
            </div>

            <div className="flex shrink-0 items-center justify-end gap-1.5 pl-5 sm:pl-0">
              {job.status === "saved" && job.transactionId && (
                <Link
                  href={`/money/${job.transactionId}`}
                  onClick={() => onNavigate?.()}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[11px] font-medium text-[var(--foreground)] hover:bg-[var(--surface-subtle)]"
                >
                  <FileText className="h-3 w-3" />
                  Open in Money
                </Link>
              )}
              {job.status === "needs_review" &&
                job.extractedPayload?.extraction && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => openReview(job)}
                    className="h-7 px-2.5 text-[11px]"
                  >
                    Review &amp; Save
                  </Button>
                )}
              {job.status === "failed" && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={retryingId === job.id}
                  onClick={() => void handleRetry(job.id)}
                  className="h-7 px-2.5 text-[11px]"
                >
                  <RotateCcw className="h-3 w-3" />
                  Retry
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
