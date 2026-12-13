"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowUpRight,
  Building2,
  CheckCircle2,
  ChevronRight,
  HardDrive,
  ImagePlus,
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
import { ApprovalPoliciesCard } from "@/components/settings/approval-policies-card";
import { CloudSyncBackupCard } from "@/components/settings/cloud-sync-backup-card";
import { CustomCategoriesCard } from "@/components/settings/custom-categories-card";
import { NativePermissionsCard } from "@/components/settings/native-permissions-card";
import { VoucherBrandingCard } from "@/components/settings/voucher-branding-card";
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
import { useWorkspace } from "@/context/workspace-context";
import type { WorkspaceMemberRole } from "@/lib/approvals/approval-utils";
import { signOutAction } from "@/lib/auth/actions";
import { clearAllModuleCache } from "@/lib/cache/module-data-cache";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import {
  updateProfileAction,
  type WorkspaceMutationState,
} from "@/lib/workspace/actions";
import type {
  ApprovalPolicyRecord,
  WorkspaceCustomCategory,
  WorkspaceVoucherBranding,
} from "@/types/workspace";

export type SettingsTabKey =
  | "profile"
  | "workspaces"
  | "branding"
  | "categories"
  | "approvals"
  | "security";

interface NavItem {
  id: SettingsTabKey;
  label: string;
  description: string;
  icon: React.ReactNode;
}

const SETTINGS_NAV_GROUPS: { group: string; items: NavItem[] }[] = [
  {
    group: "ACCOUNT",
    items: [
      {
        id: "profile",
        label: "Profile",
        description: "Owner identity & currency",
        icon: <User className="h-4 w-4" />,
      },
    ],
  },
  {
    group: "WORKSPACES",
    items: [
      {
        id: "workspaces",
        label: "Workspaces",
        description: "Personal & company scopes",
        icon: <Building2 className="h-4 w-4" />,
      },
      {
        id: "branding",
        label: "Company Branding",
        description: "Logos & document identity",
        icon: <ImagePlus className="h-4 w-4" />,
      },
    ],
  },
  {
    group: "FINANCE",
    items: [
      {
        id: "categories",
        label: "Categories",
        description: "Money In & Out categories",
        icon: <Tag className="h-4 w-4" />,
      },
      {
        id: "approvals",
        label: "Approvals",
        description: "Maker-checker thresholds",
        icon: <ShieldCheck className="h-4 w-4" />,
      },
    ],
  },
  {
    group: "SYSTEM",
    items: [
      {
        id: "security",
        label: "Security & Storage",
        description: "Access rules & vault health",
        icon: <Lock className="h-4 w-4" />,
      },
    ],
  },
];

const ALL_NAV_ITEMS = SETTINGS_NAV_GROUPS.flatMap((g) => g.items);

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

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "BO";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ""}${parts[1][0] ?? ""}`.toUpperCase();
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
  initialTab?: SettingsTabKey;
  customCategoriesByWorkspace?: Record<string, WorkspaceCustomCategory[]>;
  voucherBrandingByWorkspace?: Record<string, WorkspaceVoucherBranding>;
  approvalPolicies?: ApprovalPolicyRecord[];
  rolesByWorkspace?: Record<string, WorkspaceMemberRole>;
  activeMemberCountsByWorkspace?: Record<string, number>;
  approvalsSchemaPending?: boolean;
}) {
  const router = useRouter();
  const { user, workspaces, setActiveWorkspaceId } = useWorkspace();

  const [activeTab, setActiveTab] = React.useState<SettingsTabKey>(initialTab);
  const [brandingTargetWsId, setBrandingTargetWsId] = React.useState<
    string | null
  >(null);
  const [fullNameInput, setFullNameInput] = React.useState(user.fullName);
  const [brandingDirty, setBrandingDirty] = React.useState(false);
  const [approvalsDirty, setApprovalsDirty] = React.useState(false);

  const profileDirty =
    fullNameInput.trim().length > 0 &&
    fullNameInput.trim() !== user.fullName.trim();

  const [profileState, profileAction, isSavingProfile] = React.useActionState(
    updateProfileAction,
    INITIAL_STATE,
  );

  const activeNav =
    ALL_NAV_ITEMS.find((item) => item.id === activeTab) ?? ALL_NAV_ITEMS[0];

  function selectTab(nextTab: SettingsTabKey, targetBrandingWs?: string) {
    if (nextTab === activeTab && !targetBrandingWs) return;
    const hasDirty =
      (activeTab === "profile" && profileDirty) ||
      (activeTab === "branding" && brandingDirty) ||
      (activeTab === "approvals" && approvalsDirty);

    if (
      hasDirty &&
      typeof window !== "undefined" &&
      !window.confirm(
        "You have unsaved changes in this section. Leave without saving?",
      )
    ) {
      return;
    }

    if (targetBrandingWs) {
      setBrandingTargetWsId(targetBrandingWs);
    }
    setActiveTab(nextTab);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", nextTab);
      window.history.replaceState({}, "", url.toString());
    }
  }

  const realWorkspaces = React.useMemo(
    () => workspaces.filter((w) => w.kind !== "consolidated"),
    [workspaces],
  );

  const storageStatusLabel = r2Status?.bucketReachable
    ? "Connected"
    : r2Configured
      ? "Needs attention"
      : "Disconnected";
  const storageBadgeVariant: "positive" | "warning" | "neutral" =
    r2Status?.bucketReachable
      ? "positive"
      : r2Configured
        ? "warning"
        : "neutral";

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      {/* Page Header */}
      <div className="flex flex-col gap-3 border-b border-[var(--border)] pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="mb-1 flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
            <span>Settings</span>
            <ChevronRight className="h-3.5 w-3.5" />
            <span className="font-medium text-[var(--foreground)]">
              {activeNav.label}
            </span>
          </div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
            Settings
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-[var(--muted-foreground)]">
            Manage your account, businesses, financial controls and system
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

      {/* Mobile Compact Navigation */}
      <div className="lg:hidden">
        <label
          htmlFor="mobile-settings-nav"
          className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]"
        >
          Settings Section
        </label>
        <select
          id="mobile-settings-nav"
          value={activeTab}
          onChange={(e) => selectTab(e.target.value as SettingsTabKey)}
          className={SELECT_CONTROL_CLASS}
        >
          {SETTINGS_NAV_GROUPS.map((group) => (
            <optgroup key={group.group} label={group.group}>
              {group.items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label} — {item.description}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>

      {/* Desktop 2-Column Layout: Compact Sidebar + Main Content */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[240px_minmax(0,1fr)] lg:items-start">
        <aside
          aria-label="Settings navigation"
          className="hidden lg:block sticky top-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3"
        >
          <nav className="space-y-4">
            {SETTINGS_NAV_GROUPS.map((group) => (
              <div key={group.group} className="space-y-1">
                <div className="px-2.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                  {group.group}
                </div>
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    const active = activeTab === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => selectTab(item.id)}
                        aria-current={active ? "page" : undefined}
                        className={cn(
                          "flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors cursor-pointer",
                          active
                            ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                            : "text-[var(--foreground)] hover:bg-[var(--surface-subtle)]",
                        )}
                      >
                        <span
                          className={cn(
                            "mt-0.5 shrink-0",
                            active
                              ? "text-[var(--primary-foreground)]"
                              : "text-[var(--muted-foreground)]",
                          )}
                        >
                          {item.icon}
                        </span>
                        <span className="min-w-0">
                          <span className="block text-xs font-semibold leading-tight">
                            {item.label}
                          </span>
                          <span
                            className={cn(
                              "mt-0.5 block truncate text-[11px]",
                              active
                                ? "text-[var(--primary-foreground)]/80"
                                : "text-[var(--muted-foreground)]",
                            )}
                          >
                            {item.description}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>
        </aside>

        {/* Active Settings Content */}
        <div className="min-w-0 space-y-4">
          {activeTab === "profile" && (
            <Card>
              <CardHeader className="border-b border-[var(--border)]">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-[var(--border)] bg-[var(--surface-subtle)] text-sm font-bold text-[var(--foreground)]">
                      {getInitials(fullNameInput || user.email)}
                    </div>
                    <div>
                      <CardTitle className="flex items-center gap-2">
                        <span>Owner Profile</span>
                        {profileDirty && (
                          <Badge variant="warning" className="text-[10px]">
                            Unsaved changes
                          </Badge>
                        )}
                      </CardTitle>
                      <CardDescription>
                        Account details and primary currency configuration.
                      </CardDescription>
                    </div>
                  </div>
                </div>
              </CardHeader>

              <CardContent className="pt-5 space-y-4 max-w-2xl">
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
                        value={fullNameInput}
                        onChange={(e) => setFullNameInput(e.target.value)}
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

                  <p className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/40 px-3.5 py-2.5 text-xs text-[var(--muted-foreground)]">
                    Your profile full name is used on{" "}
                    <strong className="font-medium text-[var(--foreground)]">
                      General (Personal)
                    </strong>{" "}
                    Payment Receipts and Payment Vouchers. Optional personal
                    contact overrides can be configured under{" "}
                    <button
                      type="button"
                      onClick={() => selectTab("branding")}
                      className="font-medium text-[var(--foreground)] underline cursor-pointer"
                    >
                      Company Branding
                    </button>
                    .
                  </p>

                  {profileState.status === "error" && profileState.message && (
                    <p className="rounded-[12px] border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                      {profileState.message}
                    </p>
                  )}
                  {profileState.status === "success" &&
                    profileState.message && (
                      <p className="flex items-center gap-2 rounded-[12px] border border-[var(--money-in-border)] bg-[var(--money-in-bg)] px-3 py-2 text-xs text-[var(--money-in-text)]">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        <span>{profileState.message}</span>
                      </p>
                    )}

                  <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] pt-4">
                    <span className="text-[11px] text-[var(--muted-foreground)]">
                      {profileDirty
                        ? "You have unsaved profile changes."
                        : "Profile is up to date."}
                    </span>
                    <Button
                      type="submit"
                      size="sm"
                      disabled={isSavingProfile || !profileDirty}
                    >
                      {isSavingProfile && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      )}
                      Save Profile
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          )}

          {activeTab === "workspaces" && (
            <Card>
              <CardHeader className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)]">
                <div>
                  <CardTitle>Workspaces</CardTitle>
                  <CardDescription>
                    Isolated personal and business scopes for {user.email}.
                  </CardDescription>
                </div>
                <Link
                  href="/companies"
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  <Building2 className="h-3.5 w-3.5" />
                  Manage Companies
                </Link>
              </CardHeader>
              <CardContent className="pt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                {realWorkspaces.map((ws) => {
                  const isPersonal = ws.kind === "personal";
                  const wsLogo =
                    !isPersonal
                      ? voucherBrandingByWorkspace[ws.id]?.logoDataUrl
                      : null;
                  const role =
                    rolesByWorkspace[ws.id] ??
                    (ws.ownerUserId === user.id ? "owner" : "member");
                  return (
                    <div
                      key={ws.id}
                      className={cn(
                        "flex flex-col justify-between gap-3 rounded-2xl border p-4",
                        isPersonal
                          ? "border-[#BCD4EE] bg-[#F4F8FD]/60"
                          : "border-[var(--border)] bg-[var(--surface)]",
                      )}
                    >
                      <div className="flex items-start gap-3">
                        {wsLogo ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={wsLogo}
                            alt={ws.name}
                            className="h-10 w-10 shrink-0 rounded-xl border border-[var(--border)] bg-white object-contain p-1"
                          />
                        ) : (
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] text-xs font-bold text-[var(--foreground)]">
                            {getInitials(ws.name)}
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-sm font-semibold text-[var(--foreground)]">
                              {ws.name}
                            </span>
                            <Badge variant={isPersonal ? "info" : "yellow"}>
                              {isPersonal ? "Personal" : "Company"}
                            </Badge>
                          </div>
                          <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                            {ws.industryOrSubtitle}
                          </p>
                          <div className="mt-2 flex flex-wrap items-center gap-1.5">
                            <Badge variant="outline" className="text-[10px]">
                              Role: {role}
                            </Badge>
                            <Badge variant="positive" className="text-[10px]">
                              Active
                            </Badge>
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-3">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setActiveWorkspaceId(ws.id);
                            router.push("/");
                          }}
                        >
                          <ArrowUpRight className="h-3.5 w-3.5" />
                          Open Workspace
                        </Button>
                        {!isPersonal && (
                          <Link
                            href="/companies"
                            className={buttonVariants({
                              variant: "ghost",
                              size: "sm",
                            })}
                          >
                            Manage Company
                          </Link>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => selectTab("branding", ws.id)}
                        >
                          View Branding
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          )}

          {activeTab === "branding" && (
            <VoucherBrandingCard
              key={brandingTargetWsId ?? "default"}
              initialBrandingByWorkspace={voucherBrandingByWorkspace}
              initialSelectedWorkspaceId={brandingTargetWsId}
              onDirtyChange={setBrandingDirty}
            />
          )}

          {activeTab === "categories" && (
            <CustomCategoriesCard
              initialCategoriesByWorkspace={customCategoriesByWorkspace}
            />
          )}

          {activeTab === "approvals" && (
            <ApprovalPoliciesCard
              initialPolicies={approvalPolicies}
              rolesByWorkspace={rolesByWorkspace}
              activeMemberCountsByWorkspace={activeMemberCountsByWorkspace}
              schemaPending={approvalsSchemaPending}
              onDirtyChange={setApprovalsDirty}
            />
          )}

          {activeTab === "security" && (
            <div className="space-y-4">
              <Card>
                <CardHeader className="border-b border-[var(--border)]">
                  <CardTitle>Security &amp; Access Control</CardTitle>
                  <CardDescription>
                    Workspace isolation, invite-only access, and
                    database-enforced boundaries.
                  </CardDescription>
                </CardHeader>
                <CardContent className="pt-4 space-y-2.5">
                  <SecurityRow
                    icon={
                      <Lock className="h-4 w-4 text-[var(--money-in-accent)]" />
                    }
                    title="Invite-Only Access"
                    description="Public registration is disabled. New members join only through verified workspace invitations."
                    badgeText="Active"
                    badgeVariant="positive"
                  />
                  <SecurityRow
                    icon={
                      <ShieldCheck className="h-4 w-4 text-[var(--money-in-accent)]" />
                    }
                    title="Row Level Security (RLS)"
                    description="Every business table enforces active workspace membership and role checks directly in PostgreSQL."
                    badgeText="Enforced"
                    badgeVariant="positive"
                  />
                  <SecurityRow
                    icon={
                      <Building2 className="h-4 w-4 text-[var(--money-in-accent)]" />
                    }
                    title="Workspace Isolation"
                    description="General (Personal) and each Company ledger, branding, and document vault remain strictly separated."
                    badgeText="Isolated"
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
                    <Badge variant={storageBadgeVariant}>
                      {storageStatusLabel}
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
                        Private {r2Status.providerLabel ?? "Supabase Storage"}{" "}
                        is connected and verified. Supported formats: PNG, JPG,
                        WebP, PDF, Audio, and CSV with server-side magic-byte
                        inspection and per-workspace isolation.
                      </span>
                    ) : r2Configured ? (
                      <span>
                        {r2Status?.providerLabel ?? "Supabase Storage"} is
                        configured on the server, but live bucket connectivity
                        could not be verified yet. Contact your platform
                        administrator to verify the private bucket.
                      </span>
                    ) : (
                      <span>
                        Object storage credentials are managed on the server
                        deployment. Once storage configuration is active,
                        document uploads and payment proof attachments activate
                        automatically.
                      </span>
                    )}
                  </div>
                </CardContent>
              </Card>

              <CloudSyncBackupCard />
              <NativePermissionsCard />
            </div>
          )}
        </div>
      </div>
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
          <div className="text-sm font-medium text-[var(--foreground)]">
            {title}
          </div>
          <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
            {description}
          </p>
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
  initialTab?: SettingsTabKey;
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
        voucherBrandingByWorkspace={cached.data.voucherBrandingByWorkspace}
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
