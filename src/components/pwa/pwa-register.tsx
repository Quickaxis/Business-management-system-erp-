"use client";

import * as React from "react";

/**
 * Registers the conservative static-only service worker for PWA installability.
 */
export function PwaRegister() {
  React.useEffect(() => {
    if (
      typeof window !== "undefined" &&
      "serviceWorker" in navigator &&
      window.location.hostname !== ""
    ) {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        // Silent no-op when service workers are blocked in restricted contexts
      });
    }
  }, []);

  return null;
}

