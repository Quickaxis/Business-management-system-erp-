import { Suspense } from "react";
import type { Metadata } from "next";
import { DashboardLoadingState } from "@/components/feedback/status-states";
import { PeopleManager } from "@/components/people/people-manager";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getPeopleList } from "@/lib/data/business-queries";

export const metadata: Metadata = {
  title: "People",
};

async function PeopleContent() {
  const { workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const res = await getPeopleList(scopedWorkspaceIds, workspaces);

  return (
    <PeopleManager
      initialPeople={res.data}
      schemaPending={res.schemaPending}
    />
  );
}

export default function PeoplePage() {
  return (
    <Suspense fallback={<DashboardLoadingState />}>
      <PeopleContent />
    </Suspense>
  );
}
