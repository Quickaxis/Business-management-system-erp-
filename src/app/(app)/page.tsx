import { Suspense } from "react";
import { OverviewDashboard } from "@/components/dashboard/overview-dashboard";
import { DashboardLoadingState } from "@/components/feedback/status-states";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getDashboardSummary } from "@/lib/data/business-queries";
import type { DateRangePreset } from "@/types/workspace";

const VALID_PRESETS = new Set<DateRangePreset>([
  "today",
  "week",
  "month",
  "last_month",
  "year",
  "custom",
]);

async function HomeContent({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; from?: string; to?: string }>;
}) {
  const params = await searchParams;
  const preset: DateRangePreset =
    params.period && VALID_PRESETS.has(params.period as DateRangePreset)
      ? (params.period as DateRangePreset)
      : "month";

  const { workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const summary = await getDashboardSummary(
    scopedWorkspaceIds,
    workspaces,
    preset,
    params.from,
    params.to,
  );

  return (
    <OverviewDashboard
      summary={summary.data}
      schemaPending={summary.schemaPending}
      activePreset={preset}
      customFrom={params.from ?? ""}
      customTo={params.to ?? ""}
    />
  );
}

export default function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; from?: string; to?: string }>;
}) {
  return (
    <Suspense fallback={<DashboardLoadingState />}>
      <HomeContent searchParams={searchParams} />
    </Suspense>
  );
}
