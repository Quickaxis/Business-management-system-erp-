"use client";

import Link from "next/link";
import { Lock } from "lucide-react";
import {
  BackgroundSyncBanner,
  ModuleCacheSync,
  useCachedModuleSnapshot,
} from "@/components/cache/module-cache-bridge";
import { SchemaPendingNotice } from "@/components/feedback/schema-pending-notice";
import { InlineRoutePendingState } from "@/components/feedback/status-states";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { DashboardSummaryData } from "@/lib/data/business-queries";
import { formatCurrency } from "@/lib/format";
import { MODULE_ICON_TONES } from "@/lib/theme/palette";
import { cn } from "@/lib/utils";

export function PersonalOverview({
  summary,
  schemaPending,
  errorMessage,
}: {
  summary: DashboardSummaryData;
  schemaPending: boolean;
  errorMessage?: string;
}) {
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div
            className={cn(
              "mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border",
              MODULE_ICON_TONES.personal,
            )}
          >
            <Lock className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
                Personal Workspace
              </h1>
              <Badge variant="info">
                <Lock className="h-3 w-3" />
                Isolated
              </Badge>
            </div>
            <p className="mt-1 text-xs sm:text-sm text-[var(--muted-foreground)]">
              Personal cash flow, contacts, reminders, and notes — completely
              separate from your companies.
            </p>
          </div>
        </div>

        <Link
          href="/money"
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          Open Money Ledger
        </Link>
      </div>

      {(schemaPending || errorMessage) && (
        <SchemaPendingNotice
          moduleName="Personal Workspace"
          schemaPending={schemaPending}
          errorMessage={errorMessage}
        />
      )}

      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
        <Card tone="sage" className="p-4">
          <div className="text-xs font-medium text-[var(--money-in-text)]/80">
            Personal Actual Received (Month)
          </div>
          <div className="mt-1.5 text-xl font-semibold tabular-nums text-[var(--money-in-text)]">
            {formatCurrency(summary.receivedInPeriod)}
          </div>
        </Card>
        <Card tone="coral" className="p-4">
          <div className="text-xs font-medium text-[var(--money-out-text)]/80">
            Personal Actual Paid (Month)
          </div>
          <div className="mt-1.5 text-xl font-semibold tabular-nums text-[var(--money-out-text)]">
            {formatCurrency(summary.paidInPeriod)}
          </div>
        </Card>
        <Card tone="blue" className="p-4">
          <div className="text-xs font-medium text-[var(--net-text)]/80">
            Personal Net Cash Flow
          </div>
          <div className="mt-1.5 text-xl font-semibold tabular-nums text-[var(--net-text)]">
            {formatCurrency(summary.netCashFlow)}
          </div>
        </Card>
      </div>

      {(summary.pendingInTotal > 0 ||
        summary.pendingOutTotal > 0 ||
        summary.pendingTxCount > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--pending-border)] bg-[var(--pending-bg)] px-4 py-2.5 text-xs text-[var(--pending-text)]">
          <span>
            <strong className="font-semibold">
              Personal Pending Payments ({summary.pendingTxCount})
            </strong>{" "}
            — Excluded from actual cash flow until completed.
          </span>
          <span className="tabular-nums font-medium">
            In: {formatCurrency(summary.pendingInTotal)} · Out:{" "}
            {formatCurrency(summary.pendingOutTotal)}
          </span>
        </div>
      )}

      <Card>
        <CardHeader className="border-b border-[var(--border)] pb-3">
          <CardTitle>Recent Personal Transactions</CardTitle>
        </CardHeader>
        <CardContent className="pt-3 divide-y divide-[var(--border)] text-xs">
          {summary.recentTransactions.length === 0 ? (
            <p className="py-6 text-center text-[var(--muted-foreground)]">
              No personal transactions recorded yet. Switch the top-bar
              workspace selector to Personal and use Quick Capture or Money to
              record personal entries.
            </p>
          ) : (
            summary.recentTransactions.map((tx) => (
              <Link
                key={tx.id}
                href={`/money/${tx.id}`}
                className="flex items-center justify-between rounded-xl px-1.5 -mx-1.5 py-2.5 transition-colors hover:bg-[var(--surface-subtle)]"
              >
                <div>
                  <div className="font-semibold text-[var(--foreground)]">
                    {tx.purpose}
                  </div>
                  <div className="text-[var(--muted-foreground)]">
                    {tx.personName ?? tx.category}
                  </div>
                </div>
                <span
                  className={
                    tx.direction === "in"
                      ? "font-semibold tabular-nums text-[var(--money-in-text)]"
                      : "font-semibold tabular-nums text-[var(--money-out-text)]"
                  }
                >
                  {tx.direction === "in" ? "+" : "-"}
                  {formatCurrency(tx.amount)}
                </span>
              </Link>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function PersonalCacheSync({
  data,
  schemaPending,
  errorMessage,
}: {
  data: DashboardSummaryData;
  schemaPending: boolean;
  errorMessage?: string;
}) {
  return (
    <ModuleCacheSync
      moduleKey="personal"
      data={data}
      schemaPending={schemaPending}
      errorMessage={errorMessage}
    />
  );
}

export function PersonalCachedFallback() {
  const cached = useCachedModuleSnapshot<DashboardSummaryData>("personal");
  if (!cached) {
    return (
      <InlineRoutePendingState
        title="Personal Workspace"
        description="Loading isolated personal overview..."
      />
    );
  }
  return (
    <>
      <BackgroundSyncBanner />
      <PersonalOverview
        summary={cached.data}
        schemaPending={cached.schemaPending}
      />
    </>
  );
}

