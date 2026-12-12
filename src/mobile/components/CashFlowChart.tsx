import * as React from "react";
import {
  buildSixMonthBuckets,
  type MobileTxRow,
  type MonthlyBucket,
} from "../cloud-client.ts";

export { buildSixMonthBuckets, type MonthlyBucket };

export function CashFlowChart({
  transactions,
}: {
  transactions: MobileTxRow[];
}) {
  const buckets = React.useMemo(
    () => buildSixMonthBuckets(transactions),
    [transactions],
  );
  const maxVal = Math.max(
    1,
    ...buckets.flatMap((b) => [b.inAmount, b.outAmount]),
  );

  return (
    <div className="card" style={{ display: "grid", gap: 10 }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <div>
          <strong style={{ fontSize: 14 }}>6-Month Cash Flow</strong>
          <div style={{ fontSize: 11, color: "var(--muted)" }}>
            Money In vs Money Out trend
          </div>
        </div>
        <div style={{ display: "flex", gap: 10, fontSize: 11 }}>
          <span style={{ color: "var(--money-in-text)", fontWeight: 600 }}>
            ● In
          </span>
          <span style={{ color: "var(--money-out-text)", fontWeight: 600 }}>
            ● Out
          </span>
        </div>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(6, minmax(0, 1fr))",
          gap: 8,
          alignItems: "end",
          height: 110,
          paddingTop: 8,
        }}
      >
        {buckets.map((b) => {
          const inPct = Math.max(4, Math.round((b.inAmount / maxVal) * 86));
          const outPct = Math.max(4, Math.round((b.outAmount / maxVal) * 86));
          return (
            <div
              key={b.key}
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 4,
                height: "100%",
                justifyContent: "flex-end",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "flex-end",
                  gap: 3,
                  height: 88,
                }}
              >
                <div
                  style={{
                    width: 10,
                    height: `${b.inAmount > 0 ? inPct : 3}px`,
                    background: "#397451",
                    borderRadius: "4px 4px 0 0",
                  }}
                />
                <div
                  style={{
                    width: 10,
                    height: `${b.outAmount > 0 ? outPct : 3}px`,
                    background: "#cb655d",
                    borderRadius: "4px 4px 0 0",
                  }}
                />
              </div>
              <span style={{ fontSize: 10, color: "var(--muted)" }}>
                {b.label}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
