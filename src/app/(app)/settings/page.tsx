import { Suspense } from "react";
import type { Metadata } from "next";
import {
  SettingsCachedFallback,
  SettingsCacheSync,
  SettingsShell,
} from "@/components/settings/settings-shell";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import {
  getWorkspaceApprovalPolicies,
  getWorkspaceCustomCategoriesMap,
  getWorkspaceVoucherBrandingMap,
} from "@/lib/data/business-queries";
import {
  isStorageConfigured,
  verifyActiveStorageHealth,
} from "@/lib/storage/service";

export const metadata: Metadata = {
  title: "Settings",
};

async function SettingsContent({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const params = await searchParams;
  const { user, workspaces } = await requireAuthenticatedAppContext();
  const realWorkspaceIds = workspaces
    .filter((w) => w.kind !== "consolidated")
    .map((w) => w.id);
  const [
    customCategoriesByWorkspace,
    voucherBrandingByWorkspace,
    approvalPoliciesBundle,
    storageHealth,
  ] = await Promise.all([
    getWorkspaceCustomCategoriesMap(realWorkspaceIds),
    getWorkspaceVoucherBrandingMap(realWorkspaceIds),
    getWorkspaceApprovalPolicies(workspaces, user.id),
    verifyActiveStorageHealth(),
  ]);

  const initialTab =
    params.tab === "workspaces" ||
    params.tab === "branding" ||
    params.tab === "security" ||
    params.tab === "approvals" ||
    params.tab === "categories"
      ? params.tab
      : "profile";

  return (
    <>
      <SettingsCacheSync
        data={{
          customCategoriesByWorkspace,
          voucherBrandingByWorkspace,
          approvalPolicies: approvalPoliciesBundle.policies,
          rolesByWorkspace: approvalPoliciesBundle.rolesByWorkspace,
          activeMemberCountsByWorkspace:
            approvalPoliciesBundle.activeMemberCountsByWorkspace,
          approvalsSchemaPending: approvalPoliciesBundle.schemaPending,
        }}
      />
      <SettingsShell
        key={initialTab}
        r2Configured={isStorageConfigured()}
        r2Status={{
          providerLabel: storageHealth.providerLabel,
          configured: storageHealth.configured,
          status: storageHealth.status,
          bucketReachable: storageHealth.bucketReachable,
          uploadDownloadAvailable: storageHealth.uploadDownloadAvailable,
          lastVerifiedAt: storageHealth.lastVerifiedAt,
        }}
        initialTab={initialTab}
        customCategoriesByWorkspace={customCategoriesByWorkspace}
        voucherBrandingByWorkspace={voucherBrandingByWorkspace}
        approvalPolicies={approvalPoliciesBundle.policies}
        rolesByWorkspace={approvalPoliciesBundle.rolesByWorkspace}
        activeMemberCountsByWorkspace={
          approvalPoliciesBundle.activeMemberCountsByWorkspace
        }
        approvalsSchemaPending={approvalPoliciesBundle.schemaPending}
      />
    </>
  );
}

export default function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  return (
    <Suspense
      fallback={<SettingsCachedFallback r2Configured={isStorageConfigured()} />}
    >
      <SettingsContent searchParams={searchParams} />
    </Suspense>
  );
}
