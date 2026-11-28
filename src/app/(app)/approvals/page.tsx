import { Suspense } from "react";
import type { Metadata } from "next";
import {
  ApprovalsCachedFallback,
  ApprovalsCacheSync,
  ApprovalsManager,
} from "@/components/approvals/approvals-manager";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getApprovalsCenterData } from "@/lib/data/business-queries";

export const metadata: Metadata = {
  title: "Approvals",
};

async function ApprovalsContent() {
  const { user, workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const res = await getApprovalsCenterData(
    scopedWorkspaceIds,
    workspaces,
    user.id,
  );

  return (
    <>
      <ApprovalsCacheSync
        data={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
      <ApprovalsManager
        initialData={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
    </>
  );
}

export default function ApprovalsPage() {
  return (
    <Suspense fallback={<ApprovalsCachedFallback />}>
      <ApprovalsContent />
    </Suspense>
  );
}
