import { Suspense } from "react";
import { InlineRoutePendingState } from "@/components/feedback/status-states";
import { SuperAdminDashboard } from "@/components/super-admin/super-admin-dashboard";
import { requirePlatformSuperAdminPageContext } from "@/lib/auth/super-admin";
import { getSuperAdminControlPlaneData } from "@/lib/data/super-admin-queries";

async function SuperAdminPageContent() {
  const ctx = await requirePlatformSuperAdminPageContext();
  if (!ctx.authorized) {
    return null;
  }

  const res = await getSuperAdminControlPlaneData();

  return (
    <SuperAdminDashboard
      initialData={res.data}
      currentAdminId={ctx.identity.userId}
      schemaPending={res.schemaPending}
      errorMessage={res.errorMessage}
    />
  );
}

export default function SuperAdminPage() {
  return (
    <Suspense
      fallback={
        <InlineRoutePendingState
          title="Platform Control Plane"
          description="Loading platform telemetry, workspaces, users, and health..."
        />
      }
    >
      <SuperAdminPageContent />
    </Suspense>
  );
}

