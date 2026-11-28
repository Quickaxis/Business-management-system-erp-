import { Suspense } from "react";
import type { Metadata } from "next";
import {
  RecycleBinCachedFallback,
  RecycleBinCacheSync,
  RecycleBinManager,
} from "@/components/recycle-bin/recycle-bin-manager";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { queryPaginatedRecycleBinItems } from "@/lib/data/business-queries";

export const metadata: Metadata = {
  title: "Recycle Bin",
};

async function RecycleBinContent() {
  const { user, workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const res = await queryPaginatedRecycleBinItems({
    scopedWorkspaceIds,
    workspaces,
    currentUserId: user.id,
    currentUserName: user.fullName,
  });

  return (
    <>
      <RecycleBinCacheSync
        data={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
      <RecycleBinManager
        initialData={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
    </>
  );
}

export default function RecycleBinPage() {
  return (
    <Suspense fallback={<RecycleBinCachedFallback />}>
      <RecycleBinContent />
    </Suspense>
  );
}

