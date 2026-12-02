import { Suspense } from "react";
import type { Metadata } from "next";
import {
  MoneyCachedFallback,
  MoneyCacheSync,
  MoneyManager,
} from "@/components/money/money-manager";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getMoneyData } from "@/lib/data/business-queries";

export const metadata: Metadata = {
  title: "Money",
};

async function MoneyContent({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const params = await searchParams;
  const { workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const res = await getMoneyData(scopedWorkspaceIds, workspaces);

  return (
    <>
      <MoneyCacheSync
        data={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
      <MoneyManager
        transactions={res.data.transactions}
        totalTransactionsCount={res.data.totalTransactionsCount}
        obligations={res.data.obligations}
        people={res.data.people}
        projects={res.data.projects}
        customCategoriesByWorkspace={res.data.customCategoriesByWorkspace}
        summary={res.data.summary}
        reporting={res.data.reporting}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
        initialTab={params.tab ?? "overview"}
      />
    </>
  );
}

export default function MoneyPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  return (
    <Suspense fallback={<MoneyCachedFallback />}>
      <MoneyContent searchParams={searchParams} />
    </Suspense>
  );
}
