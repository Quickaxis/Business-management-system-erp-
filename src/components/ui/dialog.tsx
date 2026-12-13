"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import {
  getOverlayStackDepth,
  isBizFlowOverlayTarget,
  isNativeActivityPending,
} from "@/lib/mobile/overlay-stack";
import { cn } from "@/lib/utils";

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogPortal = DialogPrimitive.Portal;
export const DialogClose = DialogPrimitive.Close;

export const DialogOverlay = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      "fixed inset-0 z-[60] bg-[#191A17]/45 transition-opacity data-[state=open]:opacity-100 data-[state=closed]:opacity-0",
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

export const DialogContent = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    hideClose?: boolean;
    overlayId?: string;
  }
>(
  (
    {
      className,
      children,
      hideClose = false,
      overlayId,
      onPointerDownOutside,
      onFocusOutside,
      onInteractOutside,
      onEscapeKeyDown,
      ...props
    },
    ref,
  ) => (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        ref={ref}
        className={cn(
          "fixed left-1/2 top-1/2 z-[61] w-[min(calc(100vw-24px),32rem)] -translate-x-1/2 -translate-y-1/2 rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-0 text-[var(--foreground)] shadow-[0_20px_48px_-12px_rgba(25,26,23,0.22)] focus:outline-none max-h-[88dvh] overflow-y-auto overflow-x-hidden",
          className,
        )}
        onPointerDownOutside={(ev) => {
          if (
            isBizFlowOverlayTarget(ev.target) ||
            isNativeActivityPending() ||
            (overlayId ? false : getOverlayStackDepth() > 0)
          ) {
            ev.preventDefault();
            return;
          }
          onPointerDownOutside?.(ev);
        }}
        onFocusOutside={(ev) => {
          if (
            isBizFlowOverlayTarget(ev.target) ||
            isNativeActivityPending() ||
            getOverlayStackDepth() > 0
          ) {
            ev.preventDefault();
            return;
          }
          onFocusOutside?.(ev);
        }}
        onInteractOutside={(ev) => {
          if (
            isBizFlowOverlayTarget(ev.target) ||
            isNativeActivityPending() ||
            getOverlayStackDepth() > 0
          ) {
            ev.preventDefault();
            return;
          }
          onInteractOutside?.(ev);
        }}
        onEscapeKeyDown={(ev) => {
          if (isNativeActivityPending()) {
            ev.preventDefault();
            return;
          }
          onEscapeKeyDown?.(ev);
        }}
        {...props}
      >
        {children}
        {!hideClose && (
          <DialogPrimitive.Close
            className="absolute right-3.5 top-3.5 rounded-lg p-1.5 text-[var(--muted-foreground)] transition-colors hover:bg-[var(--surface-subtle)] hover:text-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25231F]/25 cursor-pointer"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  ),
);
DialogContent.displayName = DialogPrimitive.Content.displayName;

export function DialogHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("flex flex-col gap-1 px-4 pt-4 pb-2 sm:px-5 sm:pt-5 sm:pb-3", className)}
      {...props}
    />
  );
}

export const DialogTitle = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn(
      "text-base font-semibold tracking-[-0.01em] text-[var(--foreground)]",
      className,
    )}
    {...props}
  />
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;

export const DialogDescription = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("text-xs text-[var(--muted-foreground)]", className)}
    {...props}
  />
));
DialogDescription.displayName = DialogPrimitive.Description.displayName;
