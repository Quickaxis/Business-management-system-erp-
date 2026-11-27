import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { Lock } from "lucide-react";
import { SchemaPendingNotice } from "@/components/feedback/schema-pending-notice";
import { DashboardLoadingState } from "@/components/feedback/status-states";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getDashboardSummary } from "@/lib/data/business-queries";
import { formatCurrency } from "@/lib/format";
import { MODULE_ICON_TONES } from "@/lib/theme/palette";
import { cn } from "@/lib/utils";

export const metadata: Metadata = {
  title: "Personal Workspace",
};

export default function PersonalPage() {
  return (
    <Suspense fallback={<DashboardLoadingState />}>
      <PersonalContent />
    </Suspense>
  );
}

async function PersonalContent() {
  const { workspaces } = await requireAuthenticatedAppContext();
  const personalWorkspace = workspaces.find((w) => w.kind === "personal");

  const summary = await getDashboardSummary(
    personalWorkspace ? [personalWorkspace.id] : [],
    workspaces,
    "month",
  );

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

      {summary.schemaPending && (
        <SchemaPendingNotice moduleName="Personal Workspace" />
      )}

      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
        <Card tone="sage" className="p-4">
          <div className="text-xs font-medium text-[var(--money-in-text)]/80">
            Personal Actual Received (Month)
          </div>
          <div className="mt-1.5 text-xl font-semibold tabular-nums text-[var(--money-in-text)]">
            {formatCurrency(summary.data.receivedInPeriod)}
          </div>
        </Card>
        <Card tone="coral" className="p-4">
          <div className="text-xs font-medium text-[var(--money-out-text)]/80">
            Personal Actual Paid (Month)
          </div>
          <div className="mt-1.5 text-xl font-semibold tabular-nums text-[var(--money-out-text)]">
            {formatCurrency(summary.data.paidInPeriod)}
          </div>
        </Card>
        <Card tone="blue" className="p-4">
          <div className="text-xs font-medium text-[var(--net-text)]/80">
            Personal Net Cash Flow
          </div>
          <div className="mt-1.5 text-xl font-semibold tabular-nums text-[var(--net-text)]">
            {formatCurrency(summary.data.netCashFlow)}
          </div>
        </Card>
      </div>

      {(summary.data.pendingInTotal > 0 ||
        summary.data.pendingOutTotal > 0 ||
        summary.data.pendingTxCount > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--pending-border)] bg-[var(--pending-bg)] px-4 py-2.5 text-xs text-[var(--pending-text)]">
          <span>
            <strong className="font-semibold">
              Personal Pending Payments ({summary.data.pendingTxCount})
            </strong>{" "}
            — Excluded from actual cash flow until completed.
          </span>
          <span className="tabular-nums font-medium">
            In: {formatCurrency(summary.data.pendingInTotal)} · Out:{" "}
            {formatCurrency(summary.data.pendingOutTotal)}
          </span>
        </div>
      )}

      <Card>
        <CardHeader className="border-b border-[var(--border)] pb-3">
          <CardTitle>Recent Personal Transactions</CardTitle>
        </CardHeader>
        <CardContent className="pt-3 divide-y divide-[var(--border)] text-xs">
          {summary.data.recentTransactions.length === 0 ? (
            <p className="py-6 text-center text-[var(--muted-foreground)]">
              No personal transactions recorded yet. Switch the top-bar
              workspace selector to Personal and use Quick Capture or Money to
              record personal entries.
            </p>
          ) : (
            summary.data.recentTransactions.map((tx) => (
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
