import { Suspense } from "react";
import { notFound } from "next/navigation";
import { DashboardLoadingState } from "@/components/feedback/status-states";
import { PersonDetailView } from "@/components/people/person-detail-view";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getPersonDetail } from "@/lib/data/business-queries";

async function PersonDetailContent({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();
  const res = await getPersonDetail(id, scopedWorkspaceIds, workspaces);

  if (!res.data.person) {
    notFound();
  }

  return (
    <PersonDetailView
      person={res.data.person}
      transactions={res.data.transactions}
      obligations={res.data.obligations}
      leads={res.data.leads}
      upiAccounts={res.data.upiAccounts}
      notes={res.data.notes}
      documents={res.data.documents}
      workspaceBreakdown={res.data.workspaceBreakdown}
    />
  );
}

export default function PersonDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense fallback={<DashboardLoadingState />}>
      <PersonDetailContent params={params} />
    </Suspense>
  );
}
