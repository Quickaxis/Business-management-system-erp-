import { Suspense } from "react";
import type { Metadata } from "next";
import {
  LeadsCachedFallback,
  LeadsCacheSync,
  LeadsManager,
} from "@/components/leads/leads-manager";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import {
  getLeadsList,
  getWorkspaceEntityOptions,
} from "@/lib/data/business-queries";

export const metadata: Metadata = {
  title: "Leads & Follow-ups",
};

async function LeadsContent() {
  const { workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();
  const [res, entityOptions] = await Promise.all([
    getLeadsList(scopedWorkspaceIds, workspaces),
    getWorkspaceEntityOptions(scopedWorkspaceIds, {
      includeTransactions: false,
    }),
  ]);

  return (
    <>
      <LeadsCacheSync
        data={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
      <LeadsManager
        initialLeads={res.data}
        initialProjects={entityOptions.projects}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
    </>
  );
}

export default function LeadsPage() {
  return (
    <Suspense fallback={<LeadsCachedFallback />}>
      <LeadsContent />
    </Suspense>
  );
}
