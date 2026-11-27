import { Suspense } from "react";
import type { Metadata } from "next";
import { DashboardLoadingState } from "@/components/feedback/status-states";
import { MoneyManager } from "@/components/money/money-manager";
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
    <MoneyManager
      transactions={res.data.transactions}
      totalTransactionsCount={res.data.totalTransactionsCount}
      obligations={res.data.obligations}
      people={res.data.people}
      projects={res.data.projects}
      customCategoriesByWorkspace={res.data.customCategoriesByWorkspace}
      summary={res.data.summary}
      schemaPending={res.schemaPending}
      initialTab={params.tab ?? "overview"}
    />
  );
}

export default function MoneyPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  return (
    <Suspense fallback={<DashboardLoadingState />}>
      <MoneyContent searchParams={searchParams} />
    </Suspense>
  );
}
