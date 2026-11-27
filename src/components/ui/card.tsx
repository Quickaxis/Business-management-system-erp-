import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const cardVariants = cva(
  "rounded-[14px] border text-[var(--foreground)] shadow-[0_1px_2px_rgba(37,35,31,0.04)] transition-colors",
  {
    variants: {
      tone: {
        default: "border-[var(--border)] bg-[var(--surface)]",
        subtle: "border-[var(--border)] bg-[var(--surface-subtle)]",
        sage: "border-[var(--money-in-border)] bg-[var(--money-in-bg)]",
        coral: "border-[var(--money-out-border)] bg-[var(--money-out-bg)]",
        blue: "border-[var(--net-border)] bg-[var(--net-bg)]",
        yellow: "border-[var(--receivable-border)] bg-[var(--receivable-bg)]",
        lavender: "border-[var(--payable-border)] bg-[var(--payable-bg)]",
        pink: "border-[#F1B6D2] bg-[#FCEBF3]",
        peach: "border-[#F4C39B] bg-[#FDEEE1]",
      },
    },
    defaultVariants: {
      tone: "default",
    },
  },
);

export interface CardProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof cardVariants> {}

export function Card({ className, tone, ...props }: CardProps) {
  return (
    <div className={cn(cardVariants({ tone }), className)} {...props} />
  );
}

export function CardHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("flex flex-col gap-1 px-5 pt-4 pb-3", className)}
      {...props}
    />
  );
}

export function CardTitle({
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h3
      className={cn(
        "text-[15px] font-semibold leading-snug tracking-[-0.01em] text-[var(--foreground)]",
        className,
      )}
      {...props}
    />
  );
}

export function CardDescription({
  className,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p
      className={cn("text-xs text-[var(--muted-foreground)]", className)}
      {...props}
    />
  );
}

export function CardContent({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("px-5 pb-5", className)} {...props} />;
}
