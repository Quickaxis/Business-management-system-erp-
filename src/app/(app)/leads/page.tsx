import { Suspense } from "react";
import type { Metadata } from "next";
import { DashboardLoadingState } from "@/components/feedback/status-states";
import { LeadsManager } from "@/components/leads/leads-manager";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getLeadsList } from "@/lib/data/business-queries";

export const metadata: Metadata = {
  title: "Leads & Follow-ups",
};

async function LeadsContent() {
  const { workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();
  const res = await getLeadsList(scopedWorkspaceIds, workspaces);

  return (
    <LeadsManager
      initialLeads={res.data}
      schemaPending={res.schemaPending}
    />
  );
}

export default function LeadsPage() {
  return (
    <Suspense fallback={<DashboardLoadingState />}>
      <LeadsContent />
    </Suspense>
  );
}
