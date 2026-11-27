import { InlineRoutePendingState } from "@/components/feedback/status-states";

export default function GlobalLoading() {
  return (
    <div className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6">
      <InlineRoutePendingState title="Business OS" description="Preparing your workspace..." />
    </div>
  );
}

