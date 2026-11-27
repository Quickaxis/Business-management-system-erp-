import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { ProfileRow, WorkspaceRow } from "@/lib/supabase/types";
import type { AuthenticatedUser, Workspace } from "@/types/workspace";

export const WORKSPACE_COOKIE_NAME = "business_os_workspace";

export interface AuthenticatedAppContext {
  user: AuthenticatedUser;
  workspaces: Workspace[];
  activeWorkspaceId: string;
  activeWorkspace: Workspace;
  /** Authorized workspace IDs represented by the active selection (excludes Personal when All Companies is active) */
  scopedWorkspaceIds: string[];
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

    const [{ data: profileData }, { data: workspaceRows }] = await Promise.all([
      supabase
        .from("profiles")
        .select("id, full_name, avatar_url, created_at, updated_at")
        .eq("id", user.id)
        .maybeSingle<ProfileRow>(),
      supabase
        .from("workspaces")
        .select(
          "id, name, type, business_type, owner_user_id, created_at, updated_at",
        )
        .order("type", { ascending: true })
        .order("created_at", { ascending: true })
        .returns<WorkspaceRow[]>(),
    ]);

    const mappedWorkspaces = (workspaceRows ?? []).map(mapWorkspaceRow);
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
    const matchedWorkspace = allWorkspaces.find(
      (w) => w.id === preferredWorkspaceId,
    );
    const activeWorkspace = matchedWorkspace ?? consolidatedView;

    const scopedWorkspaceIds =
      activeWorkspace.kind === "consolidated"
        ? companyWorkspaces.map((w) => w.id)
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
    };
  },
);
