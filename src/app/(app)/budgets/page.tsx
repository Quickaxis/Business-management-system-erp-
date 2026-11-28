import { Suspense } from "react";
import type { Metadata } from "next";
import {
  BudgetsCachedFallback,
  BudgetsCacheSync,
  BudgetsManager,
} from "@/components/budgets/budgets-manager";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getBudgetsListData } from "@/lib/data/business-queries";

export const metadata: Metadata = {
  title: "Budgets",
};

async function BudgetsContent() {
  const { workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const res = await getBudgetsListData(scopedWorkspaceIds, workspaces);

  return (
    <>
      <BudgetsCacheSync
        data={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
      <BudgetsManager
        initialData={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
    </>
  );
}

export default function BudgetsPage() {
  return (
    <Suspense fallback={<BudgetsCachedFallback />}>
      <BudgetsContent />
    </Suspense>
  );
}

