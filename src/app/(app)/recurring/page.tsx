import { Suspense } from "react";
import type { Metadata } from "next";
import {
  RecurringCachedFallback,
  RecurringCacheSync,
  RecurringManager,
} from "@/components/recurring/recurring-manager";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getRecurringSchedulesData } from "@/lib/data/business-queries";

export const metadata: Metadata = {
  title: "Recurring Transactions",
};

async function RecurringContent() {
  const { workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const res = await getRecurringSchedulesData(scopedWorkspaceIds, workspaces);

  return (
    <>
      <RecurringCacheSync
        data={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
      <RecurringManager
        initialData={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
    </>
  );
}

export default function RecurringPage() {
  return (
    <Suspense fallback={<RecurringCachedFallback />}>
      <RecurringContent />
    </Suspense>
  );
}

