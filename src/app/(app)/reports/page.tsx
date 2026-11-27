import { Suspense } from "react";
import type { Metadata } from "next";
import { DashboardLoadingState } from "@/components/feedback/status-states";
import { ReportsView } from "@/components/reports/reports-view";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getReportsData } from "@/lib/data/business-queries";
import type { DateRangePreset } from "@/types/workspace";

export const metadata: Metadata = {
  title: "Reports",
};

const VALID_PRESETS = new Set<DateRangePreset>([
  "today",
  "week",
  "month",
  "last_month",
  "year",
  "custom",
]);

export default function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<{
    period?: string;
    from?: string;
    to?: string;
    ws?: string;
  }>;
}) {
  return (
    <Suspense fallback={<DashboardLoadingState />}>
      <ReportsContent searchParams={searchParams} />
    </Suspense>
  );
}

async function ReportsContent({
  searchParams,
}: {
  searchParams: Promise<{
    period?: string;
    from?: string;
    to?: string;
    ws?: string;
  }>;
}) {
  const params = await searchParams;
  const preset: DateRangePreset =
    params.period && VALID_PRESETS.has(params.period as DateRangePreset)
      ? (params.period as DateRangePreset)
      : "month";

  const { workspaces, activeWorkspace, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const workspaceFilter =
    activeWorkspace.kind === "consolidated" && params.ws ? params.ws : "all";

  const res = await getReportsData(
    scopedWorkspaceIds,
    workspaces,
    preset,
    params.from,
    params.to,
    workspaceFilter,
  );

  return (
    <ReportsView
      key={`${activeWorkspace.id}|${preset}|${params.from ?? ""}|${params.to ?? ""}|${workspaceFilter}`}
      data={res.data}
      schemaPending={res.schemaPending}
      activePreset={preset}
      customFrom={params.from ?? ""}
      customTo={params.to ?? ""}
      selectedWorkspaceFilter={workspaceFilter}
    />
  );
}
