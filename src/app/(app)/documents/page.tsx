import { Suspense } from "react";
import type { Metadata } from "next";
import { DocumentsManager } from "@/components/documents/documents-manager";
import { DashboardLoadingState } from "@/components/feedback/status-states";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getDocumentsAndNotes } from "@/lib/data/business-queries";
import { isR2Configured } from "@/lib/r2/client";

export const metadata: Metadata = {
  title: "Documents & Notes",
};

async function DocumentsContent({ initialTab }: { initialTab: string }) {
  const { workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();
  const res = await getDocumentsAndNotes(scopedWorkspaceIds, workspaces);

  return (
    <DocumentsManager
      documents={res.data.documents}
      notes={res.data.notes}
      schemaPending={res.schemaPending}
      r2Configured={isR2Configured()}
      initialTab={initialTab === "notes" ? "notes" : "documents"}
    />
  );
}

export default async function DocumentsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const params = await searchParams;
  return (
    <Suspense fallback={<DashboardLoadingState />}>
      <DocumentsContent initialTab={params.tab ?? "documents"} />
    </Suspense>
  );
}
