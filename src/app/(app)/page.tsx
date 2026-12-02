import { Suspense } from "react";
import {
  DashboardCachedFallback,
  DashboardCacheSync,
  OverviewDashboard,
} from "@/components/dashboard/overview-dashboard";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getDashboardSummary } from "@/lib/data/business-queries";

async function HomeContent() {
  const { user, workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const summary = await getDashboardSummary(
    scopedWorkspaceIds,
    workspaces,
    "month",
    undefined,
    undefined,
    { userId: user.id, fullName: user.fullName },
  );

  return (
    <>
      <DashboardCacheSync
        data={summary.data}
        schemaPending={summary.schemaPending}
        errorMessage={summary.errorMessage}
        variantKey="overview"
      />
      <OverviewDashboard
        summary={summary.data}
        schemaPending={summary.schemaPending}
        errorMessage={summary.errorMessage}
      />
    </>
  );
}

export default function HomePage() {
  return (
    <Suspense fallback={<DashboardCachedFallback />}>
      <HomeContent />
    </Suspense>
  );
}
