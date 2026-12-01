import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { isMissingColumnError } from "@/lib/data/query-error-utils";
import { isCurrentUserPlatformSuperAdmin } from "@/lib/auth/super-admin";
import {
  evaluateSupportModeMutationAllowed,
  resolvePlatformSupportContext,
} from "@/lib/super-admin/super-admin-utils";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { ProfileRow, WorkspaceRow } from "@/lib/supabase/types";
import type { AuthenticatedUser, Workspace } from "@/types/workspace";

export const WORKSPACE_COOKIE_NAME = "business_os_workspace";
export const SUPPORT_WORKSPACE_COOKIE_NAME = "business_os_support_workspace";

export interface AuthenticatedAppContext {
  user: AuthenticatedUser;
  workspaces: Workspace[];
  activeWorkspaceId: string;
  activeWorkspace: Workspace;
  /** Authorized workspace IDs represented by the active selection (excludes Personal when All Companies is active) */
  scopedWorkspaceIds: string[];
  isSupportMode: boolean;
  supportModeReadOnly: boolean;
}

function mapWorkspaceRow(row: WorkspaceRow): Workspace {
  const isPersonal = row.type === "personal";
  return {
    id: row.id,
    name: row.name,
    shortLabel: row.name,
    kind: isPersonal ? "personal" : "company",
    businessType: row.business_type,
    industryOrSubtitle:
      row.business_type ||
      (isPersonal ? "Isolated personal workspace" : "Company workspace"),
    accentHex: isPersonal ? "#1d4ed8" : "#0f172a",
    currency: "INR",
    ownerUserId: row.owner_user_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Validates the authenticated user server-side via supabase.auth.getUser()
 * and loads their profile, authorized workspaces, and validated active workspace scope.
 * Cached per-request via React.cache so layouts and nested Server Pages share one lookup.
 */
export const requireAuthenticatedAppContext = cache(
  async (): Promise<AuthenticatedAppContext> => {
    await connection();

    if (!isSupabaseConfigured()) {
      redirect("/login");
    }

    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      redirect("/login");
    }

    const cookieStore = await cookies();
    const preferredWorkspaceId =
      cookieStore.get(WORKSPACE_COOKIE_NAME)?.value?.trim() || "all-companies";
    const rawSupportWorkspaceId =
      cookieStore.get(SUPPORT_WORKSPACE_COOKIE_NAME)?.value?.trim() || null;

    const profileExt = await supabase
      .from("profiles")
      .select("id, full_name, avatar_url, account_status, created_at, updated_at")
      .eq("id", user.id)
      .maybeSingle<ProfileRow & { account_status?: string }>();

    const profileRes =
      profileExt.error && isMissingColumnError(profileExt.error)
        ? await supabase
            .from("profiles")
            .select("id, full_name, avatar_url, created_at, updated_at")
            .eq("id", user.id)
            .maybeSingle<ProfileRow & { account_status?: string }>()
        : profileExt;

    if (profileRes.data?.account_status === "suspended") {
      redirect("/auth/error?reason=account_suspended");
    }

    const wsExt = await supabase
      .from("workspaces")
      .select(
        "id, name, type, business_type, status, owner_user_id, created_at, updated_at",
      )
      .order("type", { ascending: true })
      .order("created_at", { ascending: true })
      .returns<(WorkspaceRow & { status?: string })[]>();

    const wsRes =
      wsExt.error && isMissingColumnError(wsExt.error)
        ? await supabase
            .from("workspaces")
            .select(
              "id, name, type, business_type, owner_user_id, created_at, updated_at",
            )
            .order("type", { ascending: true })
            .order("created_at", { ascending: true })
            .returns<(WorkspaceRow & { status?: string })[]>()
        : wsExt;

    const profileData = profileRes.data;
    const workspaceRows = wsRes.data;

    const mappedWorkspaces = (workspaceRows ?? []).map((row) => ({
      ...mapWorkspaceRow(row),
      status: (row.status === "suspended" ? "suspended" : "active") as
        | "active"
        | "suspended",
    }));
    const activeCompanyWorkspaces = mappedWorkspaces.filter(
      (w) => w.kind === "company" && w.status !== "suspended",
    );
    const companyWorkspaces = mappedWorkspaces.filter(
      (w) => w.kind === "company",
    );
    const personalWorkspaces = mappedWorkspaces.filter(
      (w) => w.kind === "personal",
    );

    const consolidatedView: Workspace = {
      id: "all-companies",
      name: "All Companies",
      shortLabel: "All Companies",
      kind: "consolidated",
      businessType: null,
      industryOrSubtitle:
        companyWorkspaces.length > 0
          ? `${companyWorkspaces.length} ${
              companyWorkspaces.length === 1 ? "company" : "companies"
            } (excludes Personal)`
          : "Consolidated business view",
      accentHex: "#0f172a",
      currency: "INR",
    };

    const allWorkspaces = [
      consolidatedView,
      ...companyWorkspaces,
      ...personalWorkspaces,
    ];

    // Never trust cookie blindly: verify preferredWorkspaceId is in the user's authorized list
    const isSuperAdmin = rawSupportWorkspaceId
      ? await isCurrentUserPlatformSuperAdmin()
      : false;
    const supportCtx = resolvePlatformSupportContext({
      isPlatformSuperAdmin: isSuperAdmin,
      supportWorkspaceId: rawSupportWorkspaceId,
      userWorkspaceIds: mappedWorkspaces.map((w) => w.id),
    });

    let activeWorkspace: Workspace | undefined;
    let verifiedDbSupportSession = false;
    if (supportCtx.isSupportMode && supportCtx.supportWorkspaceId) {
      const { data: verifyData } = await supabase.rpc(
        "platform_verify_active_support_session",
        { p_workspace_id: supportCtx.supportWorkspaceId },
      );
      verifiedDbSupportSession = Boolean(
        (verifyData as { active?: boolean } | null)?.active,
      );

      activeWorkspace = allWorkspaces.find(
        (w) => w.id === supportCtx.supportWorkspaceId,
      );
      if (!activeWorkspace && verifiedDbSupportSession) {
        const { data: rpcData } = await supabase.rpc(
          "platform_list_workspaces_page",
          {
            p_page: 1,
            p_page_size: 25,
            p_search: supportCtx.supportWorkspaceId,
            p_status: "all",
            p_type: "all",
          },
        );
        const items = Array.isArray(
          (rpcData as { items?: unknown[] } | null)?.items,
        )
          ? ((rpcData as { items: Record<string, unknown>[] }).items ?? [])
          : [];
        const matched = items.find(
          (item) => String(item.id) === supportCtx.supportWorkspaceId,
        );
        if (matched) {
          const isPersonal = matched.type === "personal";
          activeWorkspace = {
            id: String(matched.id),
            name: String(matched.name ?? "Workspace"),
            shortLabel: String(matched.name ?? "Workspace"),
            kind: isPersonal ? "personal" : "company",
            businessType:
              typeof matched.business_type === "string"
                ? matched.business_type
                : null,
            industryOrSubtitle:
              typeof matched.business_type === "string" && matched.business_type
                ? matched.business_type
                : isPersonal
                  ? "Isolated personal workspace"
                  : "Customer workspace (Support View)",
            accentHex: isPersonal ? "#1d4ed8" : "#6d28d9",
            currency: "INR",
            status: matched.status === "suspended" ? "suspended" : "active",
            ownerUserId:
              typeof matched.owner_user_id === "string"
                ? matched.owner_user_id
                : undefined,
            createdAt:
              typeof matched.created_at === "string"
                ? matched.created_at
                : undefined,
            updatedAt:
              typeof matched.updated_at === "string"
                ? matched.updated_at
                : undefined,
          };
        }
      }
    }

    if (!activeWorkspace) {
      activeWorkspace =
        allWorkspaces.find((w) => w.id === preferredWorkspaceId) ??
        consolidatedView;
    }

    const isSupportModeActive =
      supportCtx.isSupportMode &&
      activeWorkspace.id === supportCtx.supportWorkspaceId &&
      (verifiedDbSupportSession || !supportCtx.supportModeReadOnly);
    const supportModeReadOnly =
      isSupportModeActive && !verifiedDbSupportSession && supportCtx.supportModeReadOnly;

    const scopedWorkspaceIds =
      activeWorkspace.kind === "consolidated"
        ? activeCompanyWorkspaces.map((w) => w.id)
        : activeWorkspace.status === "suspended"
          ? []
          : [activeWorkspace.id];

    const fullName =
      profileData?.full_name?.trim() ||
      (typeof user.user_metadata?.full_name === "string"
        ? user.user_metadata.full_name.trim()
        : "") ||
      user.email?.split("@")[0] ||
      "Owner";

    return {
      user: {
        id: user.id,
        email: user.email ?? "",
        fullName,
        avatarUrl: profileData?.avatar_url ?? null,
        createdAt: profileData?.created_at ?? user.created_at,
      },
      workspaces: allWorkspaces,
      activeWorkspaceId: activeWorkspace.id,
      activeWorkspace,
      scopedWorkspaceIds,
      isSupportMode: isSupportModeActive,
      supportModeReadOnly,
    };
  },
);

/**
 * Server-side check for mutating Server Actions and API routes.
 * Returns { allowed: false, reason } if the caller is an active Platform Super
 * Admin currently viewing a third-party customer workspace in read-only support mode.
 */
export async function checkWritableSupportContext(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  userId: string,
): Promise<{ allowed: boolean; reason?: string }> {
  const cookieStore = await cookies();
  const rawSupportWorkspaceId =
    cookieStore.get(SUPPORT_WORKSPACE_COOKIE_NAME)?.value?.trim() || null;

  if (!rawSupportWorkspaceId) {
    return { allowed: true };
  }

  const isSuperAdmin = await isCurrentUserPlatformSuperAdmin();
  if (!isSuperAdmin) {
    return { allowed: true };
  }

  const { data: memberRow } = await supabase
    .from("workspace_members")
    .select("workspace_id")
    .eq("workspace_id", rawSupportWorkspaceId)
    .eq("user_id", userId)
    .eq("status", "active")
    .maybeSingle();

  const supportCtx = resolvePlatformSupportContext({
    isPlatformSuperAdmin: true,
    supportWorkspaceId: rawSupportWorkspaceId,
    userWorkspaceIds: memberRow ? [rawSupportWorkspaceId] : [],
  });

  if (supportCtx.isSupportMode && supportCtx.supportModeReadOnly) {
    const { data: verifyData } = await supabase.rpc(
      "platform_verify_active_support_session",
      { p_workspace_id: rawSupportWorkspaceId },
    );
    if ((verifyData as { active?: boolean } | null)?.active === true) {
      return { allowed: true };
    }
  }

  return evaluateSupportModeMutationAllowed({
    isSupportMode: supportCtx.isSupportMode,
    supportModeReadOnly: supportCtx.supportModeReadOnly,
  });
}

export async function assertWritableSupportContext(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  userId: string,
): Promise<void> {
  const check = await checkWritableSupportContext(supabase, userId);
  if (!check.allowed) {
    throw new Error(
      check.reason ??
        "Read-only Platform Support Mode is active. Modifications are blocked.",
    );
  }
}
