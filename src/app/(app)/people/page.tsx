import { Suspense } from "react";
import type { Metadata } from "next";
import {
  PeopleCachedFallback,
  PeopleCacheSync,
  PeopleManager,
} from "@/components/people/people-manager";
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
    <>
      <PeopleCacheSync
        data={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
      <PeopleManager
        initialPeople={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
    </>
  );
}

export default function PeoplePage() {
  return (
    <Suspense fallback={<PeopleCachedFallback />}>
      <PeopleContent />
    </Suspense>
  );
}
