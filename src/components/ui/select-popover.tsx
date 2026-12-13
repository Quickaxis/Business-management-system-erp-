"use client";

import * as React from "react";
import { Check, ChevronDown } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

export interface SelectPopoverOption {
  value: string;
  label: string;
  description?: string;
  group?: string;
}

export function SelectPopover({
  value,
  onValueChange,
  options,
  placeholder = "Select...",
  ariaLabel,
  className,
  contentClassName,
  align = "start",
  disabled = false,
}: {
  value: string;
  onValueChange: (value: string) => void;
  options: SelectPopoverOption[];
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  contentClassName?: string;
  align?: "start" | "end" | "center";
  disabled?: boolean;
}) {
  const selectedOption = options.find((opt) => opt.value === value);

  const grouped = React.useMemo(() => {
    const groups: { name: string | null; items: SelectPopoverOption[] }[] = [];
    for (const opt of options) {
      const g = opt.group ?? null;
      const existing = groups.find((x) => x.name === g);
      if (existing) existing.items.push(opt);
      else groups.push({ name: g, items: [opt] });
    }
    return groups;
  }, [options]);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button
          type="button"
          aria-label={ariaLabel ?? placeholder}
          disabled={disabled}
          className={cn(
            "flex h-9 w-full items-center justify-between gap-2 rounded-[12px] border border-[var(--border)] bg-[var(--surface)] px-3 text-left text-xs font-medium text-[var(--foreground)] shadow-2xs transition-colors hover:bg-[var(--surface-subtle)]/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]/25 disabled:opacity-50 cursor-pointer",
            className,
          )}
        >
          <span className="truncate">
            {selectedOption ? selectedOption.label : placeholder}
          </span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align={align}
        className={cn(
          "z-[70] min-w-[210px] max-w-[90vw] max-h-[min(320px,65dvh)] overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-1.5 shadow-[0_18px_40px_-10px_rgba(25,26,23,0.2)]",
          contentClassName,
        )}
      >
        {grouped.map((group, groupIdx) => (
          <React.Fragment key={group.name ?? `g-${groupIdx}`}>
            {groupIdx > 0 && <DropdownMenuSeparator />}
            {group.name && (
              <DropdownMenuLabel className="px-2.5 py-1 text-[10px]">
                {group.name}
              </DropdownMenuLabel>
            )}
            {group.items.map((opt) => {
              const isSelected = opt.value === value;
              return (
                <DropdownMenuItem
                  key={opt.value}
                  onSelect={() => onValueChange(opt.value)}
                  className={cn(
                    "flex min-h-[40px] items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-xs transition-colors",
                    isSelected
                      ? "bg-[var(--surface-subtle)] font-semibold text-[var(--foreground)]"
                      : "text-[var(--foreground)] hover:bg-[var(--surface-subtle)]/60",
                  )}
                >
                  <div className="min-w-0">
                    <div className="truncate">{opt.label}</div>
                    {opt.description && (
                      <div className="truncate text-[10px] font-normal text-[var(--muted-foreground)]">
                        {opt.description}
                      </div>
                    )}
                  </div>
                  {isSelected && (
                    <Check className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" />
                  )}
                </DropdownMenuItem>
              );
            })}
          </React.Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
