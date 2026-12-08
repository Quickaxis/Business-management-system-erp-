import { Suspense } from "react";
import { notFound } from "next/navigation";
import { InlineRoutePendingState } from "@/components/feedback/status-states";
import { LeadDetailView } from "@/components/leads/lead-detail-view";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import {
  getLeadDetail,
  getWorkspaceEntityOptions,
} from "@/lib/data/business-queries";

async function LeadDetailContent({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { workspaces } = await requireAuthenticatedAppContext();
  const res = await getLeadDetail(id, workspaces);

  if (!res.data.lead) {
    notFound();
  }

  const entityOptions = await getWorkspaceEntityOptions(
    [res.data.lead.workspaceId],
    { includeTransactions: false },
  );

  return (
    <LeadDetailView
      lead={res.data.lead}
      activities={res.data.activities}
      projects={entityOptions.projects}
    />
  );
}

export default function LeadDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense
      fallback={
        <InlineRoutePendingState
          title="Lead Detail"
          description="Loading prospect requirements and follow-up timeline..."
        />
      }
    >
      <LeadDetailContent params={params} />
    </Suspense>
  );
}
