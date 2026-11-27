import { Suspense } from "react";
import { notFound } from "next/navigation";
import { SchemaPendingNotice } from "@/components/feedback/schema-pending-notice";
import { InlineRoutePendingState } from "@/components/feedback/status-states";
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
  // Person Detail always shows all data across every real workspace the user
  // has access to, regardless of the active consolidated/single-workspace scope.
  // This prevents transactions saved to a personal workspace from disappearing
  // when the user is in "All Companies" (consolidated) view — which intentionally
  // excludes personal from scopedWorkspaceIds for the list/dashboard pages.
  const allRealWorkspaceIds = workspaces
    .filter((w) => w.kind !== "consolidated")
    .map((w) => w.id);
  const personScopedIds =
    allRealWorkspaceIds.length > 0 ? allRealWorkspaceIds : scopedWorkspaceIds;
  const res = await getPersonDetail(id, personScopedIds, workspaces);

  if (!res.data.person) {
    if (res.schemaPending || res.errorMessage) {
      return (
        <SchemaPendingNotice
          moduleName="Contact Profile"
          schemaPending={res.schemaPending}
          errorMessage={res.errorMessage}
        />
      );
    }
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
      schemaPending={res.schemaPending}
      errorMessage={res.errorMessage}
    />
  );
}

export default function PersonDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense
      fallback={
        <InlineRoutePendingState
          title="Contact Profile"
          description="Loading ledger balance, UPI accounts, and activity history..."
        />
      }
    >
      <PersonDetailContent params={params} />
    </Suspense>
  );
}
