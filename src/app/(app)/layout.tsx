import * as React from "react";
import { Suspense } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { InlineRoutePendingState } from "@/components/feedback/status-states";
import { AppShell } from "@/components/layout/app-shell";
import { DeploymentVersionGuard } from "@/components/layout/deployment-version-guard";
import { WorkspaceProvider } from "@/context/workspace-context";
import { listMyPendingInvitations } from "@/lib/actions/invitation-actions";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { isCurrentUserPlatformSuperAdmin } from "@/lib/auth/super-admin";
import { getSidebarAttentionCounts } from "@/lib/data/business-queries";
import { queryPlatformWorkspacesPage } from "@/lib/data/super-admin-queries";
import { isStorageConfigured } from "@/lib/storage/service";
import type { Workspace } from "@/types/workspace";

async function AuthenticatedAppShell({
  children,
}: {
  children: React.ReactNode;
}) {
  // Defer request-time auth & Supabase SDK calls out of Next.js 16 static prerendering
  await connection();
  const [
    {
      user,
      workspaces,
      activeWorkspaceId,
      activeWorkspace,
      scopedWorkspaceIds,
      isSupportMode,
      supportModeReadOnly,
    },
    isSuperAdmin,
    pendingInvitationsRes,
  ] = await Promise.all([
    requireAuthenticatedAppContext(),
    isCurrentUserPlatformSuperAdmin(),
    listMyPendingInvitations(),
  ]);

  const initialAttentionCounts =
    await getSidebarAttentionCounts(scopedWorkspaceIds);

  let platformWorkspaces: Workspace[] = [];
  if (isSuperAdmin) {
    const wsRes = await queryPlatformWorkspacesPage({
      page: 1,
      pageSize: 100,
      status: "all",
      type: "all",
    });
    platformWorkspaces = wsRes.pageData.items.map((w) => ({
      id: w.id,
      name: w.name,
      shortLabel: w.name,
      kind: w.type === "personal" ? "personal" : "company",
      businessType: w.businessType,
      industryOrSubtitle: w.ownerEmail || w.ownerName,
      accentHex: w.type === "personal" ? "#1d4ed8" : "#6d28d9",
      currency: "INR",
      status: w.status,
      ownerUserId: w.ownerUserId,
      createdAt: w.createdAt,
      updatedAt: w.updatedAt,
    }));
  }

  const effectiveWorkspaces =
    isSupportMode && !workspaces.some((w) => w.id === activeWorkspace.id)
      ? [...workspaces, activeWorkspace]
      : workspaces;

  const hasActiveCompanyWorkspace = effectiveWorkspaces.some(
    (w) => w.kind === "company" && w.status !== "suspended",
  );
  if (
    !isSuperAdmin &&
    !isSupportMode &&
    !hasActiveCompanyWorkspace &&
    pendingInvitationsRes.invitations.length === 0
  ) {
    redirect("/onboarding/company");
  }

  const deploymentId =
    process.env.VERCEL_DEPLOYMENT_ID ??
    process.env.NEXT_DEPLOYMENT_ID ??
    "local";

  return (
    <WorkspaceProvider
      initialUser={user}
      initialWorkspaces={effectiveWorkspaces}
      initialPlatformWorkspaces={platformWorkspaces}
      initialActiveWorkspaceId={activeWorkspaceId}
      r2Configured={isStorageConfigured()}
      isPlatformSuperAdmin={isSuperAdmin}
      isSupportMode={isSupportMode}
      supportModeReadOnly={supportModeReadOnly}
    >
      <DeploymentVersionGuard initialDeploymentId={deploymentId} />
      <AppShell
        pendingInvitationsCount={pendingInvitationsRes.invitations.length}
        initialAttentionCounts={initialAttentionCounts}
      >
        {children}
      </AppShell>
    </WorkspaceProvider>
  );
}

function AppShellFallback() {
  return (
    <div className="mx-auto min-h-dvh max-w-[1440px] bg-[var(--background)] px-4 py-8 sm:px-6">
      <InlineRoutePendingState title="BizFlow" description="Loading your workspace..." />
    </div>
  );
}

export default function ProtectedAppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <Suspense fallback={<AppShellFallback />}>
      <AuthenticatedAppShell>{children}</AuthenticatedAppShell>
    </Suspense>
  );
}
