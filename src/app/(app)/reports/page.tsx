import { Suspense } from "react";
import type { Metadata } from "next";
import {
  ReportsCachedFallback,
  ReportsCacheSync,
  ReportsView,
} from "@/components/reports/reports-view";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getReportsData } from "@/lib/data/business-queries";
import { validateReportFilterParams } from "@/lib/reports/report-utils";

export const metadata: Metadata = {
  title: "Reports",
};

interface ReportsSearchParams {
  period?: string;
  compare?: string;
  from?: string;
  to?: string;
  ws?: string;
  direction?: string;
  category?: string;
  personId?: string;
  projectId?: string;
  method?: string;
}

export default function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<ReportsSearchParams>;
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
  searchParams: Promise<ReportsSearchParams>;
}) {
  const params = await searchParams;
  const { workspaces, activeWorkspace, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const isConsolidated = activeWorkspace.kind === "consolidated";
  const validated = validateReportFilterParams({
    scopedWorkspaceIds,
    isConsolidated,
    period: params.period,
    compare: params.compare,
    from: params.from,
    to: params.to,
    ws: params.ws,
    direction: params.direction,
    category: params.category,
    personId: params.personId,
    projectId: params.projectId,
    method: params.method,
  });

  const safeFilters = validated.ok
    ? validated
    : validateReportFilterParams({
        scopedWorkspaceIds,
        isConsolidated,
      });

  const res = await getReportsData(
    scopedWorkspaceIds,
    workspaces,
    safeFilters.preset,
    safeFilters.customFrom,
    safeFilters.customTo,
    safeFilters.workspaceFilterId,
    {
      compareMode: safeFilters.compareMode,
      direction: safeFilters.direction,
      category: safeFilters.category,
      personId: safeFilters.personId,
      projectId: safeFilters.projectId,
      paymentMethod: safeFilters.paymentMethod,
    },
  );

  const customFrom = safeFilters.customFrom ?? "";
  const customTo = safeFilters.customTo ?? "";
  const variantKey = [
    safeFilters.preset,
    safeFilters.compareMode,
    customFrom,
    customTo,
    safeFilters.workspaceFilterId,
    safeFilters.direction,
    safeFilters.category,
    safeFilters.personId,
    safeFilters.projectId,
    safeFilters.paymentMethod,
  ].join("|");

  return (
    <>
      <ReportsCacheSync
        data={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
        variantKey={variantKey}
      />
      <ReportsView
        key={`${activeWorkspace.id}|${variantKey}`}
        data={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage ?? (!validated.ok ? validated.errorMessage : undefined)}
        activePreset={safeFilters.preset}
        customFrom={customFrom}
        customTo={customTo}
        selectedWorkspaceFilter={safeFilters.workspaceFilterId}
      />
    </>
  );
}
