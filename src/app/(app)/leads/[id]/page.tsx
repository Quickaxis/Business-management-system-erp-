import { Suspense } from "react";
import { notFound } from "next/navigation";
import { InlineRoutePendingState } from "@/components/feedback/status-states";
import { LeadDetailView } from "@/components/leads/lead-detail-view";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import {
  getDocumentsAndNotes,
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

  const [entityOptions, docsRes] = await Promise.all([
    getWorkspaceEntityOptions([res.data.lead.workspaceId], {
      includeTransactions: false,
    }),
    getDocumentsAndNotes([res.data.lead.workspaceId], workspaces),
  ]);
  const leadDocuments = docsRes.data.documents.filter((d) => d.leadId === id);

  return (
    <LeadDetailView
      lead={res.data.lead}
      activities={res.data.activities}
      projects={entityOptions.projects}
      leadDocuments={leadDocuments}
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
