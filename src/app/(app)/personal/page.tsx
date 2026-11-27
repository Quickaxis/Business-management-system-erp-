import { Suspense } from "react";
import type { Metadata } from "next";
import {
  PersonalCachedFallback,
  PersonalCacheSync,
  PersonalOverview,
} from "@/components/personal/personal-overview";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getDashboardSummary } from "@/lib/data/business-queries";

export const metadata: Metadata = {
  title: "Personal Workspace",
};

export default function PersonalPage() {
  return (
    <Suspense fallback={<PersonalCachedFallback />}>
      <PersonalContent />
    </Suspense>
  );
}

async function PersonalContent() {
  const { workspaces } = await requireAuthenticatedAppContext();
  const personalWorkspace = workspaces.find((w) => w.kind === "personal");

  const summary = await getDashboardSummary(
    personalWorkspace ? [personalWorkspace.id] : [],
    workspaces,
    "month",
  );

  return (
    <>
      <PersonalCacheSync
        data={summary.data}
        schemaPending={summary.schemaPending}
        errorMessage={summary.errorMessage}
      />
      <PersonalOverview
        summary={summary.data}
        schemaPending={summary.schemaPending}
        errorMessage={summary.errorMessage}
      />
    </>
  );
}
