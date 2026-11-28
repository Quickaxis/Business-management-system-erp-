import { Suspense } from "react";
import { notFound } from "next/navigation";
import { BudgetDetailView } from "@/components/budgets/budget-detail-view";
import { InlineRoutePendingState } from "@/components/feedback/status-states";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getBudgetDetailData } from "@/lib/data/business-queries";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function BudgetDetailContent({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!UUID_RE.test(id)) {
    notFound();
  }

  const { user, workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const res = await getBudgetDetailData(
    id,
    scopedWorkspaceIds,
    workspaces,
    user.id,
  );

  return (
    <BudgetDetailView
      data={res.data}
      schemaPending={res.schemaPending}
      errorMessage={res.errorMessage}
    />
  );
}

export default function BudgetDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense
      fallback={
        <InlineRoutePendingState
          title="Budget Detail"
          description="Loading allocated limit, contributing transactions, and period history..."
        />
      }
    >
      <BudgetDetailContent params={params} />
    </Suspense>
  );
}

