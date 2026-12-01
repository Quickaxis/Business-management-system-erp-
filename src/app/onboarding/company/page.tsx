import { connection } from "next/server";
import { redirect } from "next/navigation";
import { CompanyOnboardingForm } from "@/components/onboarding/company-onboarding-form";
import { listMyPendingInvitations } from "@/lib/actions/invitation-actions";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { isCurrentUserPlatformSuperAdmin } from "@/lib/auth/super-admin";

export default async function CompanyOnboardingPage() {
  await connection();
  const [{ user, workspaces, isSupportMode }, isSuperAdmin, pendingInvitationsRes] =
    await Promise.all([
      requireAuthenticatedAppContext(),
      isCurrentUserPlatformSuperAdmin(),
      listMyPendingInvitations(),
    ]);

  if (isSuperAdmin && !isSupportMode) {
    redirect("/super-admin");
  }

  const hasActiveCompanyWorkspace = workspaces.some(
    (w) => w.kind === "company" && w.status !== "suspended",
  );
  if (hasActiveCompanyWorkspace) {
    redirect("/");
  }

  return (
    <main className="min-h-dvh bg-slate-50">
      <CompanyOnboardingForm
        userName={user.fullName || user.email}
        pendingInvitationsCount={pendingInvitationsRes.invitations.length}
      />
    </main>
  );
}

