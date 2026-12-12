import { getMobileSupabase, notifyMutationSuccess } from "./supabase-client.ts";

export interface PendingInvitationItem {
  id: string;
  workspaceId: string;
  workspaceName: string;
  workspaceType: string;
  role: string;
  invitedByEmail?: string | null;
  createdAt: string;
}

export async function listMyPendingInvitations(): Promise<{
  invitations: PendingInvitationItem[];
  error?: string;
}> {
  const supabase = getMobileSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user?.email) return { invitations: [] };

  const { data, error } = await supabase
    .from("workspace_invitations")
    .select("id, workspace_id, role, created_at, workspaces(name, type)")
    .eq("email", user.email.toLowerCase())
    .eq("status", "pending")
    .order("created_at", { ascending: false });

  if (error) return { invitations: [], error: error.message };

  const invitations: PendingInvitationItem[] = (data ?? []).map((row) => {
    const ws = row.workspaces as { name?: string; type?: string } | null;
    return {
      id: String(row.id),
      workspaceId: String(row.workspace_id),
      workspaceName: ws?.name ?? "Workspace",
      workspaceType: ws?.type ?? "business",
      role: String(row.role ?? "staff"),
      createdAt: String(row.created_at ?? ""),
    };
  });

  return { invitations };
}

export async function acceptWorkspaceInvitationAction(invitationId: string): Promise<{
  ok: boolean;
  error?: string;
}> {
  const supabase = getMobileSupabase();
  const { error } = await supabase.rpc("accept_workspace_invitation", {
    p_invitation_id: invitationId,
  });
  if (error) {
    return { ok: false, error: error.message };
  }
  notifyMutationSuccess();
  return { ok: true };
}
