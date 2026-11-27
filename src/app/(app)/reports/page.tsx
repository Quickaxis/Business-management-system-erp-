import { Suspense } from "react";
import type { Metadata } from "next";
import {
  ReportsCachedFallback,
  ReportsCacheSync,
  ReportsView,
} from "@/components/reports/reports-view";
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
    <Suspense fallback={<ReportsCachedFallback />}>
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

  const customFrom = params.from ?? "";
  const customTo = params.to ?? "";

  return (
    <>
      <ReportsCacheSync
        data={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
        variantKey={`${preset}|${customFrom}|${customTo}|${workspaceFilter}`}
      />
      <ReportsView
        key={`${activeWorkspace.id}|${preset}|${customFrom}|${customTo}|${workspaceFilter}`}
        data={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
        activePreset={preset}
        customFrom={customFrom}
        customTo={customTo}
        selectedWorkspaceFilter={workspaceFilter}
      />
    </>
  );
}
