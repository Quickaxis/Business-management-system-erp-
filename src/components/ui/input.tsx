import * as React from "react";
import { cn } from "@/lib/utils";

export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, type = "text", ...props }, ref) => (
  <input
    ref={ref}
    type={type}
    className={cn(
      "flex h-9 w-full rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 text-sm text-[var(--foreground)] placeholder:text-[#8E8677] transition-colors focus-visible:border-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25231F]/15 disabled:cursor-not-allowed disabled:bg-[var(--surface-subtle)] disabled:opacity-60",
      className,
    )}
    {...props}
  />
));
Input.displayName = "Input";
