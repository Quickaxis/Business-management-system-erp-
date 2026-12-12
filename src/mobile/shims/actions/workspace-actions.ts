import { getMobileSupabase, notifyMutationSuccess } from "./supabase-client.ts";

export interface WorkspaceActionResult {
  ok: boolean;
  error?: string;
  workspace?: { id: string; name: string };
}

export async function createCompanyWorkspaceAction(input: {
  name: string;
  industryOrSubtitle?: string;
}): Promise<WorkspaceActionResult> {
  const supabase = getMobileSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in." };

  const { data, error } = await supabase
    .from("workspaces")
    .insert({
      name: input.name.trim(),
      type: "business",
      owner_user_id: user.id,
    })
    .select("id, name")
    .single();
  if (error || !data) {
    return { ok: false, error: error?.message ?? "Failed to create company." };
  }
  notifyMutationSuccess();
  return { ok: true, workspace: { id: String(data.id), name: String(data.name) } };
}

export async function updateCompanyWorkspaceAction(input: {
  workspaceId: string;
  name?: string;
}): Promise<WorkspaceActionResult> {
  const supabase = getMobileSupabase();
  const { error } = await supabase
    .from("workspaces")
    .update({ name: input.name?.trim() })
    .eq("id", input.workspaceId);
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function updateProfileAction(input: {
  fullName?: string;
}): Promise<WorkspaceActionResult> {
  const supabase = getMobileSupabase();
  const { error } = await supabase.auth.updateUser({
    data: { full_name: input.fullName?.trim() },
  });
  if (error) return { ok: false, error: error.message };
  notifyMutationSuccess();
  return { ok: true };
}

export async function setActiveWorkspaceCookieAction(): Promise<void> {
  // Handled in local WorkspaceProvider state on mobile
}
