"use client";

import * as React from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { formatCompactCurrency, formatCurrency } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { MonthlyCashFlowPoint } from "@/types/workspace";

interface CashFlowChartProps {
  data: MonthlyCashFlowPoint[];
  workspaceName: string;
  periodLabel?: string;
  trendRange?: "6m" | "12m";
  onTrendRangeChange?: (range: "6m" | "12m") => void;
  compact?: boolean;
  hideTrendToggle?: boolean;
  headerAction?: React.ReactNode;
}

export function CashFlowChart({
  data,
  workspaceName,
  periodLabel,
  trendRange: controlledTrendRange,
  onTrendRangeChange,
  compact = false,
  hideTrendToggle = false,
  headerAction,
}: CashFlowChartProps) {
  const [hoveredIndex, setHoveredIndex] = React.useState<number | null>(null);
  const [internalTrendRange, setInternalTrendRange] = React.useState<
    "6m" | "12m"
  >("6m");

  const trendRange = controlledTrendRange ?? internalTrendRange;
  const setTrendRange = React.useCallback(
    (next: "6m" | "12m") => {
      setHoveredIndex(null);
      if (onTrendRangeChange) onTrendRangeChange(next);
      else setInternalTrendRange(next);
    },
    [onTrendRangeChange],
  );

  const visibleData = React.useMemo(() => {
    if (trendRange === "6m" && data.length > 6) {
      return data.slice(-6);
    }
    return data;
  }, [data, trendRange]);

  const hasActivity = React.useMemo(
    () => visibleData.some((point) => point.received > 0 || point.paid > 0),
    [visibleData],
  );

  const maxValue = React.useMemo(() => {
    const peak = visibleData.reduce(
      (max, point) => Math.max(max, point.received, point.paid),
      0,
    );
    return peak > 0 ? peak : 1;
  }, [visibleData]);

  const activePoint =
    hoveredIndex !== null && visibleData[hoveredIndex]
      ? visibleData[hoveredIndex]
      : visibleData[visibleData.length - 1];

  const gridStyle = React.useMemo(
    () => ({
      gridTemplateColumns: `repeat(${Math.max(1, visibleData.length)}, minmax(0, 1fr))`,
    }),
    [visibleData.length],
  );

  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between border-b border-[var(--border)] pb-3.5 sm:pb-4">
        <div>
          <CardTitle>Monthly Cash Flow</CardTitle>
          <CardDescription>
            Actual money received vs. paid ({workspaceName}
            {periodLabel ? ` · ${periodLabel}` : ""} ·{" "}
            {visibleData.length === 12 ? "12-month trend" : "6-month trend"})
          </CardDescription>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs">
          <div className="flex items-center gap-1.5 text-[var(--foreground)] font-medium">
            <span className="h-2.5 w-2.5 rounded-xs bg-[var(--money-in-accent)]" />
            <span>Money In</span>
          </div>
          <div className="flex items-center gap-1.5 text-[var(--foreground)] font-medium">
            <span className="h-2.5 w-2.5 rounded-xs bg-[var(--money-out-accent)]" />
            <span>Money Out</span>
          </div>

          {!hideTrendToggle && data.length > 6 && (
            <div
              role="group"
              aria-label="Chart trend window"
              className="inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-0.5"
            >
              <button
                type="button"
                onClick={() => setTrendRange("6m")}
                className={cn(
                  "rounded-md px-2 py-0.5 text-[11px] font-semibold transition-colors cursor-pointer",
                  trendRange === "6m"
                    ? "bg-[var(--surface)] text-[var(--foreground)] shadow-2xs"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                )}
              >
                6M
              </button>
              <button
                type="button"
                onClick={() => setTrendRange("12m")}
                className={cn(
                  "rounded-md px-2 py-0.5 text-[11px] font-semibold transition-colors cursor-pointer",
                  trendRange === "12m"
                    ? "bg-[var(--surface)] text-[var(--foreground)] shadow-2xs"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                )}
              >
                12M
              </button>
            </div>
          )}

          {headerAction}
        </div>
      </CardHeader>

      <CardContent className="flex flex-1 flex-col justify-between pt-4">
        {visibleData.length === 0 || !hasActivity ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)]/55 px-3.5 py-2.5 text-xs">
              <span className="font-medium text-[var(--foreground)]">
                No settled cash flow activity in the last {visibleData.length}{" "}
                months
              </span>
              <span className="text-[var(--muted-foreground)] tabular-nums">
                In: ₹0 · Out: ₹0
              </span>
            </div>

            {visibleData.length > 0 && (
              <div>
                <div
                  className="grid gap-2 sm:gap-4 h-12 items-end border-b border-[var(--border-strong)] pb-1"
                  style={gridStyle}
                >
                  {visibleData.map((point) => (
                    <div
                      key={point.month}
                      className="flex justify-center gap-1 sm:gap-1.5"
                      aria-label={`${point.month}: ₹0 received, ₹0 paid`}
                    >
                      <span className="h-[2px] w-3.5 sm:w-5 rounded-full bg-[var(--border-strong)]" />
                      <span className="h-[2px] w-3.5 sm:w-5 rounded-full bg-[var(--border-strong)]" />
                    </div>
                  ))}
                </div>
                <div
                  className="mt-2 grid gap-2 sm:gap-4 text-center"
                  style={gridStyle}
                >
                  {visibleData.map((point) => (
                    <div key={point.month} className="space-y-0.5">
                      <div className="text-[11px] sm:text-xs font-medium text-[var(--muted-foreground)]">
                        {point.month}
                      </div>
                      <div className="hidden sm:block text-[10px] text-[var(--muted-foreground)] tabular-nums">
                        ₹0
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Selected / Hovered Month Breakdown Strip */}
            {activePoint && (
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs">
                <span className="font-semibold text-[var(--foreground)]">
                  {activePoint.month} Summary
                </span>
                <div className="flex flex-wrap items-center gap-3 sm:gap-4 tabular-nums">
                  <span className="text-[var(--muted-foreground)]">
                    In:{" "}
                    <strong className="font-semibold text-[var(--money-in-text)]">
                      {formatCurrency(activePoint.received)}
                    </strong>
                  </span>
                  <span className="text-[var(--muted-foreground)]">
                    Out:{" "}
                    <strong className="font-semibold text-[var(--money-out-text)]">
                      {formatCurrency(activePoint.paid)}
                    </strong>
                  </span>
                  <span className="text-[var(--muted-foreground)]">
                    Net:{" "}
                    <strong className="font-semibold text-[var(--net-text)]">
                      {formatCurrency(activePoint.received - activePoint.paid)}
                    </strong>
                  </span>
                </div>
              </div>
            )}

            {/* Classic Grouped Vertical Bar Chart on Warm Gridlines */}
            <div className="relative pt-2 overflow-x-auto">
              <div className={cn(visibleData.length > 6 ? "min-w-[520px]" : "")}>
                <div
                  className={cn(
                    "relative grid gap-2 sm:gap-4 items-end border-b border-[var(--border-strong)] pb-2",
                    compact ? "h-[150px] sm:h-[165px]" : "h-[165px] sm:h-[190px]",
                  )}
                  style={gridStyle}
                >
                  <div className="pointer-events-none absolute inset-x-0 top-1/4 border-t border-dashed border-[var(--border)]" />
                  <div className="pointer-events-none absolute inset-x-0 top-2/4 border-t border-dashed border-[var(--border)]" />
                  <div className="pointer-events-none absolute inset-x-0 top-3/4 border-t border-dashed border-[var(--border)]" />

                  {visibleData.map((point, idx) => {
                    const receivedPct =
                      point.received > 0
                        ? Math.max(4, Math.round((point.received / maxValue) * 100))
                        : 0;
                    const paidPct =
                      point.paid > 0
                        ? Math.max(4, Math.round((point.paid / maxValue) * 100))
                        : 0;
                    const isActive =
                      hoveredIndex === idx ||
                      (hoveredIndex === null && idx === visibleData.length - 1);
                    const net = point.received - point.paid;

                    return (
                      <button
                        key={point.month}
                        type="button"
                        onMouseEnter={() => setHoveredIndex(idx)}
                        onFocus={() => setHoveredIndex(idx)}
                        onMouseLeave={() => setHoveredIndex(null)}
                        onClick={() => setHoveredIndex(idx)}
                        className={cn(
                          "relative z-10 group flex h-full flex-col justify-end rounded-xl px-1 pt-2 transition-colors focus:outline-none cursor-pointer",
                          isActive
                            ? "bg-[var(--surface-subtle)]/55"
                            : "hover:bg-[var(--surface-subtle)]/40",
                        )}
                        aria-label={`${point.month}: Received ${formatCurrency(
                          point.received,
                        )}, Paid ${formatCurrency(point.paid)}`}
                      >
                        {hoveredIndex === idx && (
                          <div
                            className={cn(
                              "pointer-events-none absolute top-1 z-30 w-40 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2 text-left shadow-md text-[11px] tabular-nums",
                              idx === 0
                                ? "left-1"
                                : idx >= visibleData.length - 1
                                  ? "right-1"
                                  : "left-1/2 -translate-x-1/2",
                            )}
                          >
                            <div className="mb-1 font-semibold text-[var(--foreground)]">
                              {point.month}
                            </div>
                            <div className="flex items-center justify-between text-[var(--money-in-text)]">
                              <span>In</span>
                              <span className="font-semibold">
                                {formatCurrency(point.received)}
                              </span>
                            </div>
                            <div className="flex items-center justify-between text-[var(--money-out-text)]">
                              <span>Out</span>
                              <span className="font-semibold">
                                {formatCurrency(point.paid)}
                              </span>
                            </div>
                            <div className="mt-1 flex items-center justify-between border-t border-[var(--border)] pt-1 font-semibold text-[var(--net-text)]">
                              <span>Net</span>
                              <span>{formatCurrency(net)}</span>
                            </div>
                          </div>
                        )}

                        <div className="flex h-full w-full items-end justify-center gap-1 sm:gap-1.5">
                          {receivedPct > 0 ? (
                            <div
                              className={cn(
                                "rounded-t-[6px] transition-all duration-200",
                                visibleData.length > 6
                                  ? "w-2.5 sm:w-3.5"
                                  : "w-3.5 sm:w-5",
                                isActive
                                  ? "bg-[var(--money-in-accent)]"
                                  : "bg-[var(--pastel-sage)]",
                              )}
                              style={{ height: `${receivedPct}%` }}
                              title={`Received: ${formatCurrency(point.received)}`}
                            />
                          ) : (
                            <span
                              className={cn(
                                "h-[2px] rounded-full bg-[var(--border-strong)]",
                                visibleData.length > 6
                                  ? "w-2.5 sm:w-3.5"
                                  : "w-3.5 sm:w-5",
                              )}
                            />
                          )}

                          {paidPct > 0 ? (
                            <div
                              className={cn(
                                "rounded-t-[6px] transition-all duration-200",
                                visibleData.length > 6
                                  ? "w-2.5 sm:w-3.5"
                                  : "w-3.5 sm:w-5",
                                isActive
                                  ? "bg-[var(--money-out-accent)]"
                                  : "bg-[#F0AAA3]",
                              )}
                              style={{ height: `${paidPct}%` }}
                              title={`Paid: ${formatCurrency(point.paid)}`}
                            />
                          ) : (
                            <span
                              className={cn(
                                "h-[2px] rounded-full bg-[var(--border-strong)]",
                                visibleData.length > 6
                                  ? "w-2.5 sm:w-3.5"
                                  : "w-3.5 sm:w-5",
                              )}
                            />
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* X-axis Labels */}
                <div
                  className="mt-2.5 grid gap-2 sm:gap-4 text-center"
                  style={gridStyle}
                >
                  {visibleData.map((point, idx) => (
                    <div key={point.month} className="space-y-0.5">
                      <div
                        className={cn(
                          "text-[11px] sm:text-xs font-medium",
                          hoveredIndex === idx ||
                            (hoveredIndex === null && idx === visibleData.length - 1)
                            ? "text-[var(--foreground)] font-semibold"
                            : "text-[var(--muted-foreground)]",
                        )}
                      >
                        {point.month}
                      </div>
                      <div className="hidden sm:block text-[10px] text-[var(--muted-foreground)] tabular-nums">
                        {formatCompactCurrency(point.received - point.paid)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
