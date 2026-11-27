import { Suspense } from "react";
import { notFound } from "next/navigation";
import { DashboardLoadingState } from "@/components/feedback/status-states";
import { TransactionDetailView } from "@/components/money/transaction-detail-view";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getTransactionDetail } from "@/lib/data/business-queries";

async function TransactionDetailContent({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { workspaces } = await requireAuthenticatedAppContext();
  const res = await getTransactionDetail(id, workspaces);

  if (!res.data.transaction) {
    notFound();
  }

  return (
    <TransactionDetailView
      transaction={res.data.transaction}
      auditLogs={res.data.auditLogs}
      documents={res.data.documents}
    />
  );
}

export default function TransactionDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense fallback={<DashboardLoadingState />}>
      <TransactionDetailContent params={params} />
    </Suspense>
  );
}
