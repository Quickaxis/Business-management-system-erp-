import { Suspense } from "react";
import {
  DashboardCachedFallback,
  DashboardCacheSync,
  OverviewDashboard,
} from "@/components/dashboard/overview-dashboard";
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

  const { user, workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const summary = await getDashboardSummary(
    scopedWorkspaceIds,
    workspaces,
    preset,
    params.from,
    params.to,
    { userId: user.id, fullName: user.fullName },
  );

  const customFrom = params.from ?? "";
  const customTo = params.to ?? "";

  return (
    <>
      <DashboardCacheSync
        data={summary.data}
        schemaPending={summary.schemaPending}
        errorMessage={summary.errorMessage}
        variantKey={`${preset}|${customFrom}|${customTo}`}
      />
      <OverviewDashboard
        summary={summary.data}
        schemaPending={summary.schemaPending}
        errorMessage={summary.errorMessage}
        activePreset={preset}
        customFrom={customFrom}
        customTo={customTo}
      />
    </>
  );
}

export default function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; from?: string; to?: string }>;
}) {
  return (
    <Suspense fallback={<DashboardCachedFallback />}>
      <HomeContent searchParams={searchParams} />
    </Suspense>
  );
}
