"use client";

import * as React from "react";
import { ErrorState } from "@/components/feedback/status-states";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  React.useEffect(() => {
    console.error("Application boundary error:", error);
  }, [error]);

  return (
    <div className="py-6">
      <ErrorState
        title="Something went wrong loading this view"
        description="A rendering error occurred in this route. Your workspace configuration has not been changed."
        onRetry={reset}
      />
    </div>
  );
}

