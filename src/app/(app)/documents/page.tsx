import { Suspense } from "react";
import type { Metadata } from "next";
import {
  DocumentsCachedFallback,
  DocumentsCacheSync,
  DocumentsManager,
} from "@/components/documents/documents-manager";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import {
  getDmsReferenceData,
  getDocumentsAndNotes,
} from "@/lib/data/business-queries";
import { isStorageConfigured } from "@/lib/storage/service";

export const metadata: Metadata = {
  title: "Documents & Notes",
};

async function DocumentsContent({
  searchParams,
}: {
  searchParams: Promise<{
    tab?: string;
    view?: string;
    companyId?: string;
    projectId?: string;
    propertyId?: string;
    collectionId?: string;
  }>;
}) {
  const params = await searchParams;
  const initialTab = params.tab === "notes" ? "notes" : "documents";
  const { workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();
  const [res, dmsRefsRes] = await Promise.all([
    getDocumentsAndNotes(scopedWorkspaceIds, workspaces),
    getDmsReferenceData(scopedWorkspaceIds, workspaces),
  ]);
  const storageReady = isStorageConfigured();

  return (
    <>
      <DocumentsCacheSync
        data={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
      <DocumentsManager
        documents={res.data.documents}
        notes={res.data.notes}
        documentCategoriesByWorkspace={res.data.documentCategoriesByWorkspace}
        companyLogosByWorkspace={res.data.companyLogosByWorkspace}
        people={dmsRefsRes.people}
        leads={dmsRefsRes.leads}
        projects={dmsRefsRes.projects}
        transactions={dmsRefsRes.transactions}
        dmsRefs={dmsRefsRes}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
        r2Configured={storageReady}
        initialTab={initialTab}
        initialView={params.view}
        initialCompanyId={params.companyId ?? null}
        initialProjectId={params.projectId ?? null}
        initialPropertyId={params.propertyId ?? null}
        initialCollectionId={params.collectionId ?? null}
      />
    </>
  );
}

export default function DocumentsPage({
  searchParams,
}: {
  searchParams: Promise<{
    tab?: string;
    view?: string;
    companyId?: string;
    projectId?: string;
    propertyId?: string;
    collectionId?: string;
  }>;
}) {
  return (
    <Suspense
      fallback={<DocumentsCachedFallback r2Configured={isStorageConfigured()} />}
    >
      <DocumentsContent searchParams={searchParams} />
    </Suspense>
  );
}
