import * as React from "react";
import { Card } from "@/components/ui/card";
import { formatCurrency } from "@/lib/format";
import { cn } from "@/lib/utils";

interface MetricCardProps {
  label: string;
  amount: number;
  sublabel: string;
  tone?: "neutral" | "positive" | "negative" | "warning" | "yellow" | "lavender";
  icon?: React.ReactNode;
  className?: string;
}

const TONE_MAP = {
  positive: {
    cardTone: "sage" as const,
    valueColor: "text-[var(--money-in-text)]",
    iconBox:
      "border-[var(--money-in-border)] bg-[var(--surface)] text-[var(--money-in-accent)]",
  },
  negative: {
    cardTone: "coral" as const,
    valueColor: "text-[var(--money-out-text)]",
    iconBox:
      "border-[var(--money-out-border)] bg-[var(--surface)] text-[var(--money-out-accent)]",
  },
  neutral: {
    cardTone: "blue" as const,
    valueColor: "text-[var(--net-text)]",
    iconBox:
      "border-[var(--net-border)] bg-[var(--surface)] text-[var(--net-accent)]",
  },
  yellow: {
    cardTone: "yellow" as const,
    valueColor: "text-[var(--receivable-text)]",
    iconBox:
      "border-[var(--receivable-border)] bg-[var(--surface)] text-[var(--receivable-accent)]",
  },
  warning: {
    cardTone: "yellow" as const,
    valueColor: "text-[var(--receivable-text)]",
    iconBox:
      "border-[var(--receivable-border)] bg-[var(--surface)] text-[var(--receivable-accent)]",
  },
  lavender: {
    cardTone: "lavender" as const,
    valueColor: "text-[var(--payable-text)]",
    iconBox:
      "border-[var(--payable-border)] bg-[var(--surface)] text-[var(--payable-accent)]",
  },
};

export function MetricCard({
  label,
  amount,
  sublabel,
  tone = "neutral",
  icon,
  className,
}: MetricCardProps) {
  const styles = TONE_MAP[tone];

  return (
    <Card
      tone={styles.cardTone}
      className={cn(
        "p-3 sm:p-4 transition-all hover:shadow-[0_4px_12px_rgba(37,35,31,0.08)]",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-1.5 sm:gap-2">
        <span className="text-[11px] sm:text-xs font-semibold leading-snug text-[var(--foreground)]">
          {label}
        </span>
        {icon && (
          <span
            className={cn(
              "flex h-6 w-6 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-lg border",
              styles.iconBox,
            )}
          >
            {icon}
          </span>
        )}
      </div>

      <div
        className={cn(
          "mt-2 sm:mt-2.5 text-base sm:text-[22px] font-semibold tracking-[-0.02em] tabular-nums break-words",
          styles.valueColor,
        )}
      >
        {formatCurrency(amount)}
      </div>

      <div className="mt-1 sm:mt-1.5 text-[10px] sm:text-[11px] font-medium text-[#524D43] truncate">
        {sublabel}
      </div>
    </Card>
  );
}
