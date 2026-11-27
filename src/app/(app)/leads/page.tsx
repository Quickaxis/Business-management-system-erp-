import { Suspense } from "react";
import type { Metadata } from "next";
import {
  LeadsCachedFallback,
  LeadsCacheSync,
  LeadsManager,
} from "@/components/leads/leads-manager";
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
    <>
      <LeadsCacheSync
        data={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
      <LeadsManager
        initialLeads={res.data}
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
