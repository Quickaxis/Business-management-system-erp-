import * as React from "react";
import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { InlineRoutePendingState } from "@/components/feedback/status-states";
import { SuperAdminShell } from "@/components/super-admin/super-admin-shell";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { WorkspaceProvider } from "@/context/workspace-context";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { requirePlatformSuperAdminPageContext } from "@/lib/auth/super-admin";
import { queryPlatformWorkspacesPage } from "@/lib/data/super-admin-queries";
import { isStorageConfigured } from "@/lib/storage/service";
import type { Workspace } from "@/types/workspace";

export const metadata: Metadata = {
  title: "Platform Control · Super Admin",
};

async function SuperAdminLayoutContent({
  children,
}: {
  children: React.ReactNode;
}) {
  const ctx = await requirePlatformSuperAdminPageContext();

  if (!ctx.authorized) {
    return (
      <div className="min-h-dvh bg-[#F7F6FB] text-slate-900 flex items-center justify-center p-4">
        <Card className="max-w-lg w-full border-slate-200 bg-white text-slate-900 shadow-sm">
          <CardHeader className="border-b border-slate-100">
            <div className="flex items-center gap-2.5 text-violet-700">
              <ShieldAlert className="h-5 w-5" />
              <CardTitle className="text-slate-900">
                {ctx.schemaPending
                  ? "Platform Super Admin Schema Pending"
                  : "403 · Platform Control Restricted"}
              </CardTitle>
            </div>
            <CardDescription className="text-slate-500">
              Signed in as {ctx.userEmail || "authenticated user"}
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4 space-y-4 text-xs text-slate-600">
            <p className="leading-relaxed">{ctx.reason}</p>
            {ctx.schemaPending ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900 space-y-1.5">
                <div className="font-semibold">Bootstrap Required After Migration 016</div>
                <p>
                  Apply migration <code>20261128000016_platform_super_admin.sql</code> and bootstrap the first operator using <code>public.bootstrap_first_platform_admin(user_id, reason)</code>.
                </p>
              </div>
            ) : (
              <p className="text-slate-500">
                Tenant workspace ownership and admin roles are isolated from platform SaaS administration.
              </p>
            )}
            <div className="flex items-center gap-2 pt-1">
              <Link
                href="/"
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                Return to Business Workspace
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  const [appCtx, wsPageRes] = await Promise.all([
    requireAuthenticatedAppContext(),
    queryPlatformWorkspacesPage({
      page: 1,
      pageSize: 100,
      status: "all",
      type: "all",
    }),
  ]);

  const platformWorkspaces: Workspace[] = wsPageRes.pageData.items.map((w) => ({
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

  return (
    <WorkspaceProvider
      initialUser={appCtx.user}
      initialWorkspaces={appCtx.workspaces}
      initialPlatformWorkspaces={platformWorkspaces}
      initialActiveWorkspaceId={appCtx.activeWorkspaceId}
      r2Configured={isStorageConfigured()}
      isPlatformSuperAdmin
      isSupportMode={appCtx.isSupportMode}
      supportModeReadOnly={appCtx.supportModeReadOnly}
    >
      <SuperAdminShell identity={ctx.identity}>{children}</SuperAdminShell>
    </WorkspaceProvider>
  );
}

export default function SuperAdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <Suspense
      fallback={
        <div className="min-h-dvh bg-[#F7F6FB] p-6">
          <InlineRoutePendingState
            title="Platform Control"
            description="Verifying Platform Super Admin session..."
          />
        </div>
      }
    >
      <SuperAdminLayoutContent>{children}</SuperAdminLayoutContent>
    </Suspense>
  );
}

