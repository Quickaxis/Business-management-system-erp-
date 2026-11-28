"use client";

import * as React from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { ExtendedMonthlyCashFlowPoint } from "@/lib/data/business-queries";
import { formatCompactCurrency, formatCurrency } from "@/lib/format";
import { cn } from "@/lib/utils";

export function AdvancedCashFlowChart({
  data,
  workspaceName,
}: {
  data: ExtendedMonthlyCashFlowPoint[];
  workspaceName: string;
}) {
  const [hoveredIndex, setHoveredIndex] = React.useState<number | null>(null);
  const [showPriorYear, setShowPriorYear] = React.useState(true);

  const hasActivity = React.useMemo(
    () =>
      data.some(
        (point) =>
          point.received > 0 ||
          point.paid > 0 ||
          point.prevReceived > 0 ||
          point.prevPaid > 0,
      ),
    [data],
  );

  const maxValue = React.useMemo(() => {
    const peak = data.reduce(
      (max, p) => Math.max(max, p.received, p.paid, p.prevReceived, p.prevPaid),
      0,
    );
    return peak > 0 ? peak : 1;
  }, [data]);

  const netBounds = React.useMemo(() => {
    const vals = data.map((p) => p.netCashFlow);
    const min = Math.min(0, ...vals);
    const max = Math.max(1, ...vals);
    return { min, max, span: Math.max(1, max - min) };
  }, [data]);

  const activePoint =
    hoveredIndex !== null ? data[hoveredIndex] : data[data.length - 1];

  const trendPolylinePoints = React.useMemo(() => {
    if (data.length === 0) return "";
    return data
      .map((p, idx) => {
        const x =
          data.length === 1 ? 50 : (idx / (data.length - 1)) * 100;
        const normalized =
          (p.netCashFlow - netBounds.min) / netBounds.span;
        const y = 90 - normalized * 80;
        return `${x.toFixed(2)},${y.toFixed(2)}`;
      })
      .join(" ");
  }, [data, netBounds]);

  return (
    <Card className="flex flex-col">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between border-b border-[var(--border)] pb-3.5">
        <div>
          <CardTitle>Monthly Cash Flow & Net Trend</CardTitle>
          <CardDescription>
            12-month Money In vs. Money Out and Net Cash Flow trajectory ({workspaceName})
          </CardDescription>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <div className="flex items-center gap-1.5 font-medium text-[var(--foreground)]">
            <span className="h-2.5 w-2.5 rounded-xs bg-[var(--money-in-accent)]" />
            <span>Money In</span>
          </div>
          <div className="flex items-center gap-1.5 font-medium text-[var(--foreground)]">
            <span className="h-2.5 w-2.5 rounded-xs bg-[var(--money-out-accent)]" />
            <span>Money Out</span>
          </div>
          <div className="flex items-center gap-1.5 font-medium text-[var(--foreground)]">
            <span className="h-0.5 w-4 rounded-full bg-[var(--net-accent)]" />
            <span>Net Trend</span>
          </div>
          <button
            type="button"
            onClick={() => setShowPriorYear((v) => !v)}
            className={cn(
              "rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
              showPriorYear
                ? "border-[var(--border-strong)] bg-[var(--surface-subtle)] text-[var(--foreground)]"
                : "border-[var(--border)] text-[var(--muted-foreground)]",
            )}
          >
            {showPriorYear ? "Hide Prior Year" : "Show Prior Year"}
          </button>
        </div>
      </CardHeader>

      <CardContent className="pt-4 space-y-4">
        {data.length === 0 || !hasActivity ? (
          <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)]/55 px-4 py-6 text-center text-xs text-[var(--muted-foreground)]">
            No settled cash flow activity across the trailing 12 months in this scope.
          </div>
        ) : (
          <>
            {activePoint && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs">
                <span className="font-semibold text-[var(--foreground)]">
                  {activePoint.month}
                </span>
                <div className="flex flex-wrap items-center gap-3 sm:gap-4 tabular-nums">
                  <span className="text-[var(--muted-foreground)]">
                    In:{" "}
                    <strong className="text-[var(--money-in-text)]">
                      {formatCurrency(activePoint.received)}
                    </strong>
                  </span>
                  <span className="text-[var(--muted-foreground)]">
                    Out:{" "}
                    <strong className="text-[var(--money-out-text)]">
                      {formatCurrency(activePoint.paid)}
                    </strong>
                  </span>
                  <span className="text-[var(--muted-foreground)]">
                    Net:{" "}
                    <strong
                      className={cn(
                        activePoint.netCashFlow >= 0
                          ? "text-[var(--net-text)]"
                          : "text-[var(--money-out-text)]",
                      )}
                    >
                      {formatCurrency(activePoint.netCashFlow)}
                    </strong>
                  </span>
                  {showPriorYear && (
                    <span className="text-[11px] text-[var(--muted-foreground)]">
                      Prior Yr: +{formatCompactCurrency(activePoint.prevReceived)} / -
                      {formatCompactCurrency(activePoint.prevPaid)}
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* 12-Month Bar Chart */}
            <div className="overflow-x-auto pb-1">
              <div className="min-w-[560px]">
                <div className="relative grid grid-cols-12 gap-1.5 items-end h-[175px] border-b border-[var(--border-strong)] pb-2">
                  <div className="pointer-events-none absolute inset-x-0 top-1/4 border-t border-dashed border-[var(--border)]" />
                  <div className="pointer-events-none absolute inset-x-0 top-2/4 border-t border-dashed border-[var(--border)]" />
                  <div className="pointer-events-none absolute inset-x-0 top-3/4 border-t border-dashed border-[var(--border)]" />

                  {data.map((point, idx) => {
                    const recPct =
                      point.received > 0
                        ? Math.max(4, Math.round((point.received / maxValue) * 100))
                        : 0;
                    const paidPct =
                      point.paid > 0
                        ? Math.max(4, Math.round((point.paid / maxValue) * 100))
                        : 0;
                    const isActive =
                      hoveredIndex === idx ||
                      (hoveredIndex === null && idx === data.length - 1);

                    return (
                      <button
                        key={point.monthKey}
                        type="button"
                        onMouseEnter={() => setHoveredIndex(idx)}
                        onFocus={() => setHoveredIndex(idx)}
                        onMouseLeave={() => setHoveredIndex(null)}
                        onClick={() => setHoveredIndex(idx)}
                        aria-label={`${point.month}: received ${formatCurrency(
                          point.received,
                        )}, paid ${formatCurrency(point.paid)}`}
                        className={cn(
                          "relative z-10 flex h-full items-end justify-center gap-1 rounded-t-lg px-0.5 pt-2 transition-colors cursor-pointer",
                          isActive
                            ? "bg-[var(--surface-subtle)]/90"
                            : "hover:bg-[var(--surface-subtle)]/50",
                        )}
                      >
                        <div className="flex h-full items-end">
                          <span
                            className="w-2.5 sm:w-3 rounded-t-sm bg-[var(--money-in-accent)] transition-all"
                            style={{ height: `${recPct}%` }}
                          />
                        </div>
                        <div className="flex h-full items-end">
                          <span
                            className="w-2.5 sm:w-3 rounded-t-sm bg-[var(--money-out-accent)] transition-all"
                            style={{ height: `${paidPct}%` }}
                          />
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Net Cash Flow SVG Line Sparkline aligned directly beneath */}
                <div className="mt-2 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)]/40 px-2 py-1.5">
                  <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted-foreground)]">
                    <span>Net Cash Flow Trajectory</span>
                    <span className="tabular-nums">
                      Range: {formatCompactCurrency(netBounds.min)} to{" "}
                      {formatCompactCurrency(netBounds.max)}
                    </span>
                  </div>
                  <svg
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    className="h-12 w-full overflow-visible"
                    aria-label="Net cash flow trend line"
                  >
                    <polyline
                      fill="none"
                      stroke="var(--net-accent)"
                      strokeWidth="2.2"
                      vectorEffect="non-scaling-stroke"
                      points={trendPolylinePoints}
                    />
                  </svg>
                </div>

                <div className="mt-1.5 grid grid-cols-12 gap-1.5 text-center">
                  {data.map((point, idx) => {
                    const isActive =
                      hoveredIndex === idx ||
                      (hoveredIndex === null && idx === data.length - 1);
                    return (
                      <div key={point.monthKey}>
                        <div
                          className={cn(
                            "text-[10px] font-medium truncate",
                            isActive
                              ? "text-[var(--foreground)] font-semibold"
                              : "text-[var(--muted-foreground)]",
                          )}
                        >
                          {point.month}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

