import { DashboardLoadingState } from "@/components/feedback/status-states";

export default function GlobalLoading() {
  return (
    <div className="py-2">
      <DashboardLoadingState />
    </div>
  );
}

