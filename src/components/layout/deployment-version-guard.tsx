"use client";

import * as React from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isDeploymentMismatchError } from "@/lib/actions/action-error-utils";

export function DeploymentVersionGuard({
  initialDeploymentId,
}: {
  initialDeploymentId: string;
}) {
  const [updateAvailable, setUpdateAvailable] = React.useState(false);

  const checkServerVersion = React.useCallback(async () => {
    if (!initialDeploymentId || initialDeploymentId === "local") return;
    try {
      const res = await fetch("/api/version", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as { deploymentId?: string };
      if (
        json.deploymentId &&
        json.deploymentId !== "local" &&
        json.deploymentId !== initialDeploymentId
      ) {
        setUpdateAvailable(true);
      }
    } catch {
      // Ignore transient offline checks
    }
  }, [initialDeploymentId]);

  React.useEffect(() => {
    function onUnhandledRejection(event: PromiseRejectionEvent) {
      if (isDeploymentMismatchError(event.reason)) {
        setUpdateAvailable(true);
      }
    }

    function onVisibilityChange() {
      if (document.visibilityState === "visible") {
        void checkServerVersion();
      }
    }

    window.addEventListener("unhandledrejection", onUnhandledRejection);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [checkServerVersion]);

  if (!updateAvailable) return null;

  return (
    <div
      role="status"
      className="sticky top-0 z-50 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--pending-border)] bg-[var(--pending-bg)] px-4 py-2 text-xs text-[var(--pending-text)]"
    >
      <span className="font-medium">
        A new version of Business ERP is available. Refresh to continue.
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => window.location.reload()}
        className="h-7 bg-white text-xs"
      >
        <RefreshCw className="h-3 w-3" />
        Refresh
      </Button>
    </div>
  );
}

