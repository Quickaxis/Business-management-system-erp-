"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { z } from "zod";
import type { ActionResult } from "@/lib/actions/business-actions";
import { WORKSPACE_COOKIE_NAME } from "@/lib/auth/session";
import { createSupabaseActionClient } from "@/lib/supabase/action";
import { formatZodError } from "@/lib/validation/business-schemas";

export interface PendingWorkspaceInvitation {
  memberId: string;
  workspaceId: string;
  workspaceName: string;
  workspaceType: string;
  workspaceStatus: "active" | "suspended";
  role: string;
  invitedAt: string;
  emailConfirmed: boolean;
  accountStatus: "active" | "suspended";
}

export async function listMyPendingInvitations(): Promise<{
  invitations: PendingWorkspaceInvitation[];
  errorMessage?: string;
}> {
  const supabase = await createSupabaseActionClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { invitations: [], errorMessage: "Authentication required." };
  }

  const { data, error } = await supabase.rpc("workspace_list_my_pending_invitations");
  if (error) {
    return { invitations: [], errorMessage: error.message };
  }

  const rows = (Array.isArray(data) ? data : []) as Record<string, unknown>[];
  return {
    invitations: rows.map((row) => ({
      memberId: String(row.member_id ?? ""),
      workspaceId: String(row.workspace_id ?? ""),
      workspaceName: String(row.workspace_name ?? "Workspace"),
      workspaceType: String(row.workspace_type ?? "company"),
      workspaceStatus: row.workspace_status === "suspended" ? "suspended" : "active",
      role: String(row.role ?? "member"),
      invitedAt: String(row.invited_at ?? ""),
      emailConfirmed: Boolean(row.email_confirmed),
      accountStatus: row.account_status === "suspended" ? "suspended" : "active",
    })),
  };
}

const acceptInvitationSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace identifier."),
});

export async function acceptWorkspaceInvitationAction(
  input: unknown,
): Promise<
  ActionResult<{
    workspaceId: string;
    workspaceName: string;
    role: string;
    alreadyActive: boolean;
  }>
> {
  const parsed = acceptInvitationSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const supabase = await createSupabaseActionClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { status: "error", message: "Sign in to accept your workspace invitation." };
  }

  // Only pass workspaceId; SQL RPC enforces auth.uid() and never accepts a caller userId
  const { data, error } = await supabase.rpc("workspace_accept_invitation", {
    p_workspace_id: parsed.data.workspaceId,
  });

  if (error || !data) {
    return {
      status: "error",
      message: error?.message ?? "Unable to accept workspace invitation.",
    };
  }

  const res = data as {
    accepted?: boolean;
    already_active?: boolean;
    workspace_id?: string;
    workspace_name?: string;
    role?: string;
  };

  const workspaceId = String(res.workspace_id ?? parsed.data.workspaceId);
  const workspaceName = String(res.workspace_name ?? "Workspace");
  const role = String(res.role ?? "member");
  const alreadyActive = Boolean(res.already_active);

  // Switch active workspace context to the accepted workspace and refresh app state
  const cookieStore = await cookies();
  cookieStore.set(WORKSPACE_COOKIE_NAME, workspaceId, {
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });

  revalidatePath("/", "layout");
  return {
    status: "success",
    message: alreadyActive
      ? `${workspaceName} is already active for your account (${role}).`
      : `Accepted invitation to ${workspaceName} as ${role}.`,
    data: {
      workspaceId,
      workspaceName,
      role,
      alreadyActive,
    },
  };
}
