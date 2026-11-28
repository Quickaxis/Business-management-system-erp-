"use client";

import * as React from "react";
import Link from "next/link";
import {
  Building2,
  HardDrive,
  Loader2,
  Lock,
  LogOut,
  ShieldCheck,
  Tag,
  User,
} from "lucide-react";
import {
  BackgroundSyncBanner,
  ModuleCacheSync,
  useCachedModuleSnapshot,
} from "@/components/cache/module-cache-bridge";
import { InlineRoutePendingState } from "@/components/feedback/status-states";
import { CustomCategoriesCard } from "@/components/settings/custom-categories-card";
import { ApprovalPoliciesCard } from "@/components/settings/approval-policies-card";
import { VoucherBrandingCard } from "@/components/settings/voucher-branding-card";
import type { WorkspaceMemberRole } from "@/lib/approvals/approval-utils";
import type {
  ApprovalPolicyRecord,
  WorkspaceCustomCategory,
  WorkspaceVoucherBranding,
} from "@/types/workspace";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWorkspace } from "@/context/workspace-context";
import { clearAllModuleCache } from "@/lib/cache/module-data-cache";
import { signOutAction } from "@/lib/auth/actions";
import {
  updateProfileAction,
  type WorkspaceMutationState,
} from "@/lib/workspace/actions";

const INITIAL_STATE: WorkspaceMutationState = { status: "idle" };

function formatMemberSince(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Active account";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(d);
}

export interface TenantSafeR2HealthSummary {
  providerLabel?: string;
  configured: boolean;
  status: string;
  bucketReachable: boolean;
  uploadDownloadAvailable: boolean;
  lastVerifiedAt: string | null;
}

export function SettingsShell({
  r2Configured,
  r2Status,
  initialTab = "profile",
  customCategoriesByWorkspace = {},
  voucherBrandingByWorkspace = {},
  approvalPolicies = [],
  rolesByWorkspace = {},
  activeMemberCountsByWorkspace = {},
  approvalsSchemaPending = false,
}: {
  r2Configured?: boolean;
  r2Status?: TenantSafeR2HealthSummary;
  initialTab?: "profile" | "workspaces" | "categories" | "approvals" | "security";
  customCategoriesByWorkspace?: Record<string, WorkspaceCustomCategory[]>;
  voucherBrandingByWorkspace?: Record<string, WorkspaceVoucherBranding>;
  approvalPolicies?: ApprovalPolicyRecord[];
  rolesByWorkspace?: Record<string, WorkspaceMemberRole>;
  activeMemberCountsByWorkspace?: Record<string, number>;
  approvalsSchemaPending?: boolean;
}) {
  const { user, workspaces } = useWorkspace();

  const [profileState, profileAction, isSavingProfile] = React.useActionState(
    updateProfileAction,
    INITIAL_STATE,
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
            Settings
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-[var(--muted-foreground)]">
            Manage your owner profile, workspaces, storage status, and account
            security.
          </p>
        </div>

        <form action={signOutAction} onSubmit={() => clearAllModuleCache()}>
          <Button type="submit" variant="outline" size="sm">
            <LogOut className="h-3.5 w-3.5" />
            Sign out
          </Button>
        </form>
      </div>

      <Tabs defaultValue={initialTab} className="space-y-4">
        <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1">
          <TabsTrigger value="profile">
            <User className="h-3.5 w-3.5" />
            Profile
          </TabsTrigger>
          <TabsTrigger value="workspaces">
            <Building2 className="h-3.5 w-3.5" />
            Workspaces
          </TabsTrigger>
          <TabsTrigger value="categories">
            <Tag className="h-3.5 w-3.5" />
            Categories
          </TabsTrigger>
          <TabsTrigger value="approvals">
            <ShieldCheck className="h-3.5 w-3.5" />
            Approvals
          </TabsTrigger>
          <TabsTrigger value="security">
            <ShieldCheck className="h-3.5 w-3.5" />
            Security & Storage
          </TabsTrigger>
        </TabsList>

        <TabsContent value="profile">
          <Card>
            <CardHeader className="border-b border-[var(--border)]">
              <CardTitle>Owner Profile</CardTitle>
              <CardDescription>
                Account details and primary currency configuration.
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-5 space-y-5 max-w-xl">
              <form action={profileAction} className="space-y-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="profile-full-name"
                      className="mb-1.5 block text-xs font-medium text-[var(--foreground)]"
                    >
                      Full Name
                    </label>
                    <Input
                      id="profile-full-name"
                      name="fullName"
                      defaultValue={user.fullName}
                      required
                      disabled={isSavingProfile}
                    />
                    {profileState.fieldErrors?.fullName && (
                      <p className="mt-1 text-[11px] text-[var(--money-out-text)]">
                        {profileState.fieldErrors.fullName}
                      </p>
                    )}
                  </div>
                  <div>
                    <label
                      htmlFor="profile-email"
                      className="mb-1.5 block text-xs font-medium text-[var(--foreground)]"
                    >
                      Email Address
                    </label>
                    <Input
                      id="profile-email"
                      value={user.email}
                      readOnly
                      disabled
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--foreground)]">
                      Member Since
                    </label>
                    <Input
                      value={formatMemberSince(user.createdAt)}
                      readOnly
                      disabled
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--foreground)]">
                      Default Currency
                    </label>
                    <Input value="INR (₹)" readOnly disabled />
                  </div>
                </div>

                {profileState.status === "error" && profileState.message && (
                  <p className="rounded-[12px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                    {profileState.message}
                  </p>
                )}
                {profileState.status === "success" && profileState.message && (
                  <p className="rounded-[12px] border border-[var(--money-in-border)] bg-[var(--money-in-bg)] px-3 py-2 text-xs text-[var(--money-in-text)]">
                    {profileState.message}
                  </p>
                )}

                <div className="flex items-center justify-end border-t border-[var(--border)] pt-4">
                  <Button type="submit" size="sm" disabled={isSavingProfile}>
                    {isSavingProfile && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    Save Profile
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="workspaces" className="space-y-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)]">
              <div>
                <CardTitle>Companies & Personal Workspace</CardTitle>
                <CardDescription>
                  Isolated business and personal scopes for {user.email}.
                </CardDescription>
              </div>
              <Link
                href="/companies"
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                Manage Companies
              </Link>
            </CardHeader>
            <CardContent className="pt-4 space-y-2.5">
              {workspaces
                .filter((w) => w.kind !== "consolidated")
                .map((ws) => (
                  <div
                    key={ws.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/40 px-3.5 py-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-[var(--foreground)]">
                          {ws.name}
                        </span>
                        <Badge
                          variant={ws.kind === "personal" ? "info" : "yellow"}
                        >
                          {ws.kind === "personal" ? "Personal" : "Company"}
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                        {ws.industryOrSubtitle}
                      </p>
                    </div>
                    <Badge variant="outline">Owner</Badge>
                  </div>
                ))}
            </CardContent>
          </Card>

          <VoucherBrandingCard
            initialBrandingByWorkspace={voucherBrandingByWorkspace}
          />
        </TabsContent>

        <TabsContent value="categories">
          <CustomCategoriesCard
            initialCategoriesByWorkspace={customCategoriesByWorkspace}
          />
        </TabsContent>

        <TabsContent value="approvals">
          <ApprovalPoliciesCard
            initialPolicies={approvalPolicies}
            rolesByWorkspace={rolesByWorkspace}
            activeMemberCountsByWorkspace={activeMemberCountsByWorkspace}
            schemaPending={approvalsSchemaPending}
          />
        </TabsContent>

        <TabsContent value="security" className="space-y-4">
          <Card>
            <CardHeader className="border-b border-[var(--border)]">
              <CardTitle>Security & Access Control</CardTitle>
              <CardDescription>
                Workspace isolation, invite-only access, and database-enforced
                boundaries.
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-4 space-y-3">
              <SecurityRow
                icon={<Lock className="h-4 w-4 text-[var(--money-in-accent)]" />}
                title="Invite-Only Access & Row Level Security"
                description="Public registration is disabled and every workspace table enforces owner/member isolation in PostgreSQL."
                badgeText="Active"
                badgeVariant="positive"
              />
            </CardContent>
          </Card>

          <Card id="storage-config">
            <CardHeader className="border-b border-[var(--border)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <HardDrive className="h-4 w-4 text-[var(--muted-foreground)]" />
                    Storage — Private Document Vault
                  </CardTitle>
                  <CardDescription>
                    Server-side private object storage for bills, receipts,
                    agreements, and payment proofs.
                  </CardDescription>
                </div>
                <Badge
                  variant={
                    r2Status?.bucketReachable
                      ? "positive"
                      : "warning"
                  }
                >
                  {r2Status?.bucketReachable
                    ? "Connected"
                    : r2Configured
                      ? "Check Required"
                      : "Setup Required"}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="pt-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/45 p-3">
                  <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
                    Active Provider &amp; Bucket
                  </div>
                  <div className="mt-1 font-semibold text-[var(--foreground)]">
                    {r2Status?.providerLabel ?? "Supabase Storage"} ·{" "}
                    {!r2Configured
                      ? "Not Configured"
                      : r2Status?.bucketReachable
                        ? "Private Bucket Verified"
                        : r2Status?.status === "bucket_missing"
                          ? "Bucket Migration Pending"
                          : "Bucket Unreachable"}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/45 p-3">
                  <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
                    Upload / Download Availability
                  </div>
                  <div className="mt-1 font-semibold text-[var(--foreground)]">
                    {r2Status?.uploadDownloadAvailable
                      ? "Available (Private Proxy & Signed)"
                      : "Unavailable"}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/45 p-3">
                  <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
                    Last Verified Connection
                  </div>
                  <div className="mt-1 font-semibold text-[var(--foreground)]">
                    {r2Status?.lastVerifiedAt
                      ? formatMemberSince(r2Status.lastVerifiedAt)
                      : r2Configured
                        ? "Verification pending"
                        : "Not configured"}
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/35 p-3.5 text-[var(--muted-foreground)] leading-relaxed">
                {r2Status?.bucketReachable ? (
                  <span>
                    Private {r2Status.providerLabel ?? "Supabase Storage"} is
                    connected and verified across workspaces. Uploads use
                    server-side magic-byte inspection and remain strictly isolated
                    per company and Personal workspace.
                  </span>
                ) : r2Configured ? (
                  <span>
                    {r2Status?.providerLabel ?? "Supabase Storage"} is selected on
                    the server, but live bucket connectivity could not be
                    verified yet (for example, pending database/storage migration
                    deployment). Contact your platform administrator to verify the
                    private bucket.
                  </span>
                ) : (
                  <span>
                    Object storage credentials are managed on the server
                    deployment by the platform administrator. Once storage
                    configuration is active, uploads in Documents and payment
                    proof attachments activate automatically. Notes remain active
                    immediately using PostgreSQL.
                  </span>
                )}
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function SecurityRow({
  icon,
  title,
  description,
  badgeText,
  badgeVariant,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  badgeText: string;
  badgeVariant: "positive" | "warning" | "neutral";
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/35 p-3.5">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          {icon}
        </div>
        <div>
          <div className="text-sm font-medium text-[var(--foreground)]">{title}</div>
          <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">{description}</p>
        </div>
      </div>
      <Badge variant={badgeVariant}>{badgeText}</Badge>
    </div>
  );
}

interface CachedSettingsPayload {
  customCategoriesByWorkspace: Record<string, WorkspaceCustomCategory[]>;
  voucherBrandingByWorkspace: Record<string, WorkspaceVoucherBranding>;
  approvalPolicies?: ApprovalPolicyRecord[];
  rolesByWorkspace?: Record<string, WorkspaceMemberRole>;
  activeMemberCountsByWorkspace?: Record<string, number>;
  approvalsSchemaPending?: boolean;
}

export function SettingsCacheSync({
  data,
  schemaPending = false,
}: {
  data: CachedSettingsPayload;
  schemaPending?: boolean;
}) {
  return (
    <ModuleCacheSync
      moduleKey="settings"
      data={data}
      schemaPending={schemaPending}
    />
  );
}

export function SettingsCachedFallback({
  r2Configured = false,
  initialTab = "profile",
}: {
  r2Configured?: boolean;
  initialTab?: "profile" | "workspaces" | "categories" | "approvals" | "security";
}) {
  const cached = useCachedModuleSnapshot<CachedSettingsPayload>("settings");
  if (!cached || !cached.data?.customCategoriesByWorkspace) {
    return (
      <InlineRoutePendingState
        title="Settings"
        description="Loading profile, companies, and custom categories..."
      />
    );
  }
  return (
    <>
      <BackgroundSyncBanner />
      <SettingsShell
        key={initialTab}
        r2Configured={r2Configured}
        initialTab={initialTab}
        customCategoriesByWorkspace={cached.data.customCategoriesByWorkspace}
        voucherBrandingByWorkspace={cached.data.voucherBrandingByWorkspace ?? {}}
        approvalPolicies={cached.data.approvalPolicies ?? []}
        rolesByWorkspace={cached.data.rolesByWorkspace ?? {}}
        activeMemberCountsByWorkspace={
          cached.data.activeMemberCountsByWorkspace ?? {}
        }
        approvalsSchemaPending={cached.data.approvalsSchemaPending ?? false}
      />
    </>
  );
}
