import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ApprovalDetailView } from "@/components/approvals/approval-detail-view";
import { InlineRoutePendingState } from "@/components/feedback/status-states";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getApprovalRequestDetailData } from "@/lib/data/business-queries";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function ApprovalDetailContent({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!UUID_RE.test(id)) {
    notFound();
  }

  const { user, workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const res = await getApprovalRequestDetailData(
    id,
    scopedWorkspaceIds,
    workspaces,
    user.id,
  );

  return (
    <ApprovalDetailView
      data={res.data}
      schemaPending={res.schemaPending}
      errorMessage={res.errorMessage}
    />
  );
}

export default function ApprovalDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense
      fallback={
        <InlineRoutePendingState
          title="Approval Request"
          description="Loading request payload, policy snapshot, and decision timeline..."
        />
      }
    >
      <ApprovalDetailContent params={params} />
    </Suspense>
  );
}
