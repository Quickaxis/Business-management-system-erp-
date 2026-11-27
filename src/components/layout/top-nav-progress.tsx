"use client";

import * as React from "react";
import { usePathname } from "next/navigation";

let isNavigating = false;
const navListeners = new Set<() => void>();

function notifyNavListeners() {
  for (const listener of navListeners) {
    listener();
  }
}

function subscribeNav(listener: () => void): () => void {
  navListeners.add(listener);
  return () => {
    navListeners.delete(listener);
  };
}

function getNavSnapshot(): boolean {
  return isNavigating;
}

function getServerNavSnapshot(): boolean {
  return false;
}

export function startNavProgress() {
  if (isNavigating) return;
  isNavigating = true;
  notifyNavListeners();
}

export function endNavProgress() {
  if (!isNavigating) return;
  isNavigating = false;
  notifyNavListeners();
}

/**
 * Persistent top 2px progress bar for App Router transitions.
 * Replaces disruptive full-page skeleton flashes during module switching.
 */
export function TopNavProgress() {
  const pathname = usePathname();
  const active = React.useSyncExternalStore(
    subscribeNav,
    getNavSnapshot,
    getServerNavSnapshot,
  );

  React.useEffect(() => {
    endNavProgress();
  }, [pathname]);

  React.useEffect(() => {
    function handleClick(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest?.("a");
      if (!anchor) return;
      if (anchor.target && anchor.target !== "_self") return;
      if (anchor.hasAttribute("download")) return;

      const href = anchor.getAttribute("href");
      if (!href || !href.startsWith("/")) return;

      const current = `${window.location.pathname}${window.location.search}`;
      if (href === current) return;

      startNavProgress();
    }

    document.addEventListener("click", handleClick, true);
    return () => {
      document.removeEventListener("click", handleClick, true);
    };
  }, []);

  React.useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => {
      endNavProgress();
    }, 6000);
    return () => clearTimeout(timer);
  }, [active]);

  if (!active) return null;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-x-0 top-0 z-50 h-[2.5px] overflow-hidden bg-[var(--border)]/40"
    >
      <div className="h-full w-2/5 animate-[pulse_0.9s_ease-in-out_infinite] rounded-r-full bg-[var(--sidebar-accent)] shadow-[0_0_8px_var(--sidebar-accent)]" />
    </div>
  );
}

