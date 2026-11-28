import { Suspense } from "react";
import type { Metadata } from "next";
import {
  ActivityCachedFallback,
  ActivityCacheSync,
  AuditLogsManager,
} from "@/components/activity/audit-logs-manager";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { queryPaginatedAuditLogs } from "@/lib/data/business-queries";

export const metadata: Metadata = {
  title: "Activity & Audit Log",
};

async function ActivityContent() {
  const { user, workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const res = await queryPaginatedAuditLogs({
    scopedWorkspaceIds,
    workspaces,
    currentUserId: user.id,
    currentUserName: user.fullName,
  });

  return (
    <>
      <ActivityCacheSync
        data={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
      <AuditLogsManager
        initialData={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
    </>
  );
}

export default function ActivityPage() {
  return (
    <Suspense fallback={<ActivityCachedFallback />}>
      <ActivityContent />
    </Suspense>
  );
}

