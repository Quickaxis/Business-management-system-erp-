import * as React from "react";
import { Suspense } from "react";
import { connection } from "next/server";
import { InlineRoutePendingState } from "@/components/feedback/status-states";
import { AppShell } from "@/components/layout/app-shell";
import { WorkspaceProvider } from "@/context/workspace-context";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { isCurrentUserPlatformSuperAdmin } from "@/lib/auth/super-admin";
import { isStorageConfigured } from "@/lib/storage/service";

async function AuthenticatedAppShell({
  children,
}: {
  children: React.ReactNode;
}) {
  // Defer request-time auth & Supabase SDK calls out of Next.js 16 static prerendering
  await connection();
  const [{ user, workspaces, activeWorkspaceId }, isSuperAdmin] =
    await Promise.all([
      requireAuthenticatedAppContext(),
      isCurrentUserPlatformSuperAdmin(),
    ]);

  return (
    <WorkspaceProvider
      initialUser={user}
      initialWorkspaces={workspaces}
      initialActiveWorkspaceId={activeWorkspaceId}
      r2Configured={isStorageConfigured()}
      isPlatformSuperAdmin={isSuperAdmin}
    >
      <AppShell>{children}</AppShell>
    </WorkspaceProvider>
  );
}

function AppShellFallback() {
  return (
    <div className="mx-auto min-h-dvh max-w-[1440px] bg-[var(--background)] px-4 py-8 sm:px-6">
      <InlineRoutePendingState title="Business OS" description="Loading your workspace..." />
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
