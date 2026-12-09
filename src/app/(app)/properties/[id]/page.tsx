import { Suspense } from "react";
import { notFound } from "next/navigation";
import { SchemaPendingNotice } from "@/components/feedback/schema-pending-notice";
import { InlineRoutePendingState } from "@/components/feedback/status-states";
import { PropertyDetailView } from "@/components/properties/property-detail-view";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getPropertyDetail } from "@/lib/data/business-queries";

async function PropertyDetailContent({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { workspaces } = await requireAuthenticatedAppContext();
  const res = await getPropertyDetail(id, workspaces);

  if (!res.data.property) {
    if (res.schemaPending || res.errorMessage) {
      return (
        <SchemaPendingNotice
          moduleName="Property Detail"
          schemaPending={res.schemaPending}
          errorMessage={res.errorMessage}
        />
      );
    }
    notFound();
  }

  return (
    <PropertyDetailView
      property={res.data.property}
      transactions={res.data.transactions}
      budgets={res.data.budgets}
      documents={res.data.documents}
      documentFolders={res.data.documentFolders}
      auditLogs={res.data.auditLogs}
      financeSummary={res.data.financeSummary}
    />
  );
}

export default function PropertyDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense
      fallback={
        <InlineRoutePendingState
          title="Property Detail"
          description="Loading Land Finance, budgets, documents, and audit history..."
        />
      }
    >
      <PropertyDetailContent params={params} />
    </Suspense>
  );
}

