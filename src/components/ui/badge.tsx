import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium leading-tight whitespace-nowrap",
  {
    variants: {
      variant: {
        neutral:
          "border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--foreground)]",
        outline:
          "border-[var(--border-strong)] bg-[var(--surface)] text-[var(--muted-foreground)]",
        positive:
          "border-[var(--money-in-border)] bg-[var(--money-in-bg)] text-[var(--money-in-text)]",
        negative:
          "border-[var(--money-out-border)] bg-[var(--money-out-bg)] text-[var(--money-out-text)]",
        warning:
          "border-[var(--pending-border)] bg-[var(--pending-bg)] text-[var(--pending-text)]",
        info: "border-[var(--net-border)] bg-[var(--net-bg)] text-[var(--net-text)]",
        yellow:
          "border-[var(--receivable-border)] bg-[var(--receivable-bg)] text-[var(--receivable-text)]",
        lavender:
          "border-[var(--payable-border)] bg-[var(--payable-bg)] text-[var(--payable-text)]",
        pink: "border-[#F1B6D2] bg-[#FCEBF3] text-[#6E2E4E]",
        peach: "border-[#F4C39B] bg-[#FDEEE1] text-[#7D471F]",
        cancelled:
          "border-[var(--cancelled-border)] bg-[var(--cancelled-bg)] text-[var(--cancelled-text)]",
      },
    },
    defaultVariants: {
      variant: "neutral",
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}
