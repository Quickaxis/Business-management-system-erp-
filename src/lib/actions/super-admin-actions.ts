"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@supabase/supabase-js";
import type { ActionResult } from "@/lib/actions/business-actions";
import { requirePlatformSuperAdminMutation } from "@/lib/auth/super-admin";
import { getSupabasePublicConfig } from "@/lib/supabase/config";
import {
  formatZodError,
  platformAdminGrantSchema,
  platformAdminRevokeSchema,
  platformUserStatusSchema,
  platformWorkspaceStatusSchema,
} from "@/lib/validation/business-schemas";

function formatPlatformDbError(
  error: { code?: string; message?: string } | null,
): string {
  if (!error) return "Operation failed.";
  if (
    error.code === "42P01" ||
    error.code === "42883" ||
    error.code === "PGRST205" ||
    error.code === "PGRST202"
  ) {
    return "Platform Super Admin migration 016 is not yet applied on this database.";
  }
  return error.message || "Unable to complete platform operation.";
}

export async function setWorkspacePlatformStatusAction(
  input: unknown,
): Promise<ActionResult<{ workspaceId: string; status: string }>> {
  const parsed = platformWorkspaceStatusSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const auth = await requirePlatformSuperAdminMutation("action");
  if (!auth.ok) {
    return { status: "error", message: auth.error };
  }

  const { data, error } = await auth.supabase.rpc(
    "platform_set_workspace_status",
    {
      p_workspace_id: parsed.data.workspaceId,
      p_next_status: parsed.data.nextStatus,
      p_reason: parsed.data.reason,
    },
  );

  if (error || !data) {
    return { status: "error", message: formatPlatformDbError(error) };
  }

  revalidatePath("/super-admin");
  revalidatePath("/");
  return {
    status: "success",
    message:
      parsed.data.nextStatus === "suspended"
        ? "Workspace suspended safely (all workspace data preserved)."
        : "Workspace reactivated.",
    data: {
      workspaceId: parsed.data.workspaceId,
      status: parsed.data.nextStatus,
    },
  };
}

export async function setUserPlatformAccountStatusAction(
  input: unknown,
): Promise<
  ActionResult<{
    userId: string;
    status: string;
    authBanSynced: boolean;
  }>
> {
  const parsed = platformUserStatusSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const auth = await requirePlatformSuperAdminMutation("action");
  if (!auth.ok) {
    return { status: "error", message: auth.error };
  }

  const { data, error } = await auth.supabase.rpc("platform_set_user_status", {
    p_target_user_id: parsed.data.userId,
    p_next_status: parsed.data.nextStatus,
    p_reason: parsed.data.reason,
  });

  if (error || !data) {
    return { status: "error", message: formatPlatformDbError(error) };
  }

  // Optional official Supabase Auth Admin API ban sync ONLY when server service_role is configured
  let authBanSynced = false;
  const publicCfg = getSupabasePublicConfig();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (publicCfg && serviceRoleKey) {
    try {
      const adminClient = createClient(publicCfg.url, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { error: banErr } = await adminClient.auth.admin.updateUserById(
        parsed.data.userId,
        {
          ban_duration:
            parsed.data.nextStatus === "suspended" ? "876000h" : "none",
        },
      );
      if (!banErr) authBanSynced = true;
    } catch {
      authBanSynced = false;
    }
  }

  revalidatePath("/super-admin");
  return {
    status: "success",
    message:
      parsed.data.nextStatus === "suspended"
        ? authBanSynced
          ? "User account suspended and Auth session ban enforced."
          : "User account suspended at app/database profile layer (Auth admin key unavailable for instant session ban)."
        : authBanSynced
          ? "User account reactivated and Auth ban cleared."
          : "User account reactivated.",
    data: {
      userId: parsed.data.userId,
      status: parsed.data.nextStatus,
      authBanSynced,
    },
  };
}

export async function grantPlatformAdminAction(
  input: unknown,
): Promise<ActionResult<{ userId: string; email: string }>> {
  const parsed = platformAdminGrantSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const auth = await requirePlatformSuperAdminMutation("action");
  if (!auth.ok) {
    return { status: "error", message: auth.error };
  }

  const { data, error } = await auth.supabase.rpc("platform_grant_admin", {
    p_target_email: parsed.data.email,
    p_reason: parsed.data.reason,
  });

  if (error || !data) {
    return { status: "error", message: formatPlatformDbError(error) };
  }

  const out = data as { user_id?: string; email?: string };
  revalidatePath("/super-admin");
  return {
    status: "success",
    message: `Granted Platform Super Admin role to ${out.email ?? parsed.data.email}.`,
    data: {
      userId: out.user_id ?? "",
      email: out.email ?? parsed.data.email,
    },
  };
}

export async function revokePlatformAdminAction(
  input: unknown,
): Promise<ActionResult<{ userId: string; status: string }>> {
  const parsed = platformAdminRevokeSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const auth = await requirePlatformSuperAdminMutation("action");
  if (!auth.ok) {
    return { status: "error", message: auth.error };
  }

  const { data, error } = await auth.supabase.rpc("platform_revoke_admin", {
    p_target_user_id: parsed.data.userId,
    p_reason: parsed.data.reason,
  });

  if (error || !data) {
    return { status: "error", message: formatPlatformDbError(error) };
  }

  revalidatePath("/super-admin");
  return {
    status: "success",
    message: "Platform Super Admin privileges revoked.",
    data: {
      userId: parsed.data.userId,
      status: "revoked",
    },
  };
}

