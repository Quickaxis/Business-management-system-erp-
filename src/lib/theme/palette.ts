import type { BadgeProps } from "@/components/ui/badge";
import type { PaymentStatus } from "@/types/workspace";

/**
 * Shared form select control classes matching the warm editorial input system.
 */
export const SELECT_CONTROL_CLASS =
  "h-9 w-full rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--foreground)] transition-colors focus-visible:border-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25231F]/15 disabled:cursor-not-allowed disabled:bg-[var(--surface-subtle)] disabled:opacity-60";

export const COMPACT_SELECT_CLASS =
  "h-9 rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs font-medium text-[var(--foreground)] transition-colors focus-visible:border-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25231F]/15";

/**
 * Maps transaction statuses cleanly onto semantic pastel badge variants.
 */
export function getTransactionStatusBadgeVariant(
  status: PaymentStatus | string,
): NonNullable<BadgeProps["variant"]> {
  if (status === "pending" || status === "initiated") return "warning";
  if (status === "cancelled") return "cancelled";
  return "positive";
}

/**
 * Maps obligation statuses cleanly onto semantic pastel badge variants.
 */
export function getObligationStatusBadgeVariant(
  status: string,
): NonNullable<BadgeProps["variant"]> {
  if (status === "settled") return "positive";
  if (status === "partial") return "warning";
  if (status === "cancelled") return "cancelled";
  return "lavender";
}

/**
 * Shared module icon container tint classes adhering to each module's visual identity.
 */
export const MODULE_ICON_TONES = {
  overview: "bg-[#FAEDC5] border-[#F5DE78] text-[#79591C]",
  companies: "bg-[#FAEDC5] border-[#F5DE78] text-[#79591C]",
  people: "bg-[#FBE4EF] border-[#F1B6D2] text-[#6E2E4E]",
  moneyIn: "bg-[var(--money-in-bg)] border-[var(--money-in-border)] text-[var(--money-in-text)]",
  moneyOut: "bg-[var(--money-out-bg)] border-[var(--money-out-border)] text-[var(--money-out-text)]",
  leads: "bg-[#FBE4EF] border-[#F1B6D2] text-[#6E2E4E]",
  projects: "bg-[var(--net-bg)] border-[var(--net-border)] text-[var(--net-text)]",
  tasks: "bg-[var(--money-in-bg)] border-[var(--money-in-border)] text-[var(--money-in-text)]",
  documents: "bg-[#FCE6D2] border-[#F4C39B] text-[#7D471F]",
  reports: "bg-[var(--payable-bg)] border-[var(--payable-border)] text-[var(--payable-text)]",
  budgets: "bg-[#FAEDC5] border-[#F5DE78] text-[#79591C]",
  approvals: "bg-[#FCE6D2] border-[#F4C39B] text-[#7D471F]",
  activity: "bg-[#E7EEF9] border-[#BFCFE8] text-[#223F6B]",
  recycleBin: "bg-[#FCE6D2] border-[#F4C39B] text-[#7D471F]",
  recurring: "bg-[#E7F5ED] border-[#B2DEC5] text-[#1C5E3B]",
  notifications: "bg-[#FBE4EF] border-[#F1B6D2] text-[#6E2E4E]",
  personal: "bg-[var(--net-bg)] border-[var(--net-border)] text-[var(--net-text)]",
} as const;

