import { Suspense } from "react";
import { notFound } from "next/navigation";
import { SchemaPendingNotice } from "@/components/feedback/schema-pending-notice";
import { InlineRoutePendingState } from "@/components/feedback/status-states";
import { TransactionDetailView } from "@/components/money/transaction-detail-view";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import {
  getTransactionDetail,
  getWorkspaceEntityOptions,
  getWorkspaceVoucherBrandingMap,
} from "@/lib/data/business-queries";

async function TransactionDetailContent({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { user, workspaces } = await requireAuthenticatedAppContext();
  const realWorkspaceIds = workspaces
    .filter((w) => w.kind !== "consolidated")
    .map((w) => w.id);

  const [res, voucherBrandingByWorkspace] = await Promise.all([
    getTransactionDetail(id, workspaces, {
      userId: user.id,
      fullName: user.fullName,
    }),
    getWorkspaceVoucherBrandingMap(realWorkspaceIds),
  ]);

  if (!res.data.transaction) {
    if (res.schemaPending || res.errorMessage) {
      return (
        <SchemaPendingNotice
          moduleName="Transaction Detail"
          schemaPending={res.schemaPending}
          errorMessage={res.errorMessage}
        />
      );
    }
    notFound();
  }

  const entityOptions = await getWorkspaceEntityOptions(
    [res.data.transaction.workspaceId],
    { includeTransactions: false },
  );

  return (
    <TransactionDetailView
      transaction={res.data.transaction}
      auditLogs={res.data.auditLogs}
      documents={res.data.documents}
      voucherBrandingByWorkspace={voucherBrandingByWorkspace}
      projects={entityOptions.projects}
    />
  );
}

export default function TransactionDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense
      fallback={
        <InlineRoutePendingState
          title="Transaction Detail"
          description="Loading entry breakdown, attachments, and audit log..."
        />
      }
    >
      <TransactionDetailContent params={params} />
    </Suspense>
  );
}
