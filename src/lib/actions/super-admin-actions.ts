"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { ActionResult } from "@/lib/actions/business-actions";
import {
  SUPPORT_WORKSPACE_COOKIE_NAME,
  WORKSPACE_COOKIE_NAME,
} from "@/lib/auth/session";
import {
  applyFailClosedAuthBan,
  findWorkspaceMemberByEmail,
  SUPPORT_TOKEN_COOKIE_NAME,
} from "@/lib/super-admin/super-admin-utils";
import {
  AmbiguousTransferError,
  executePermanentUserDeletion,
  isAuthUserNotFoundError,
  loadUserDeletionTargetState,
  ManualRecoveryRequiredError,
  type SupabaseAuthErrorLike,
  type UserDeletionAuditEntry,
  type UserDeletionMembershipRow,
  type UserDeletionTargetState,
  type WorkspaceRollbackFailure,
  type WorkspaceRollbackResult,
  type WorkspaceTransferSnapshot,
} from "@/lib/super-admin/user-deletion";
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

export async function deletePlatformUserAction(
  input: unknown,
): Promise<ActionResult<{ userId: string; email: string }>> {
  const publicCfg = getSupabasePublicConfig();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!publicCfg || !serviceRoleKey) {
    return {
      status: "error",
      message:
        "Server service-role configuration (SUPABASE_SERVICE_ROLE_KEY) is required to permanently delete user accounts.",
    };
  }

  const adminClient = createClient(publicCfg.url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let actorSupabase: Awaited<
    ReturnType<typeof requirePlatformSuperAdminMutation>
  > extends infer R
    ? R extends { ok: true; supabase: infer S }
      ? S | null
      : null
    : null = null;

  const result = await executePermanentUserDeletion(input, {
    requireSuperAdmin: async () => {
      const auth = await requirePlatformSuperAdminMutation("action");
      if (!auth.ok) {
        return { ok: false, error: auth.error };
      }
      actorSupabase = auth.supabase;
      const { data: actorProfile } = await adminClient
        .from("profiles")
        .select("full_name")
        .eq("id", auth.userId)
        .maybeSingle();

      const actorName =
        (actorProfile as { full_name?: string } | null)?.full_name?.trim() ||
        auth.email ||
        "Super Admin";

      return {
        ok: true,
        actorUserId: auth.userId,
        actorName,
      };
    },

    loadTargetUserState: async (
      userId: string,
    ): Promise<UserDeletionTargetState> => {
      return loadUserDeletionTargetState(userId, {
        getAuthUser: async (id) => {
          const { data, error } = await adminClient.auth.admin.getUserById(id);
          return {
            user: data?.user ?? null,
            error: (error as SupabaseAuthErrorLike | null) ?? null,
          };
        },
        getProfile: async (id) => {
          const { data, error } = await adminClient
            .from("profiles")
            .select("full_name, account_status")
            .eq("id", id)
            .maybeSingle();
          return {
            data: data as { full_name?: string; account_status?: string } | null,
            error,
          };
        },
        getPlatformAdmin: async (id) => {
          const { data, error } = await adminClient
            .from("platform_admins")
            .select("status")
            .eq("user_id", id)
            .maybeSingle();
          return {
            data: data as { status?: string } | null,
            error,
          };
        },
        getOwnedWorkspaces: async (id) => {
          const { data, error } = await adminClient
            .from("workspaces")
            .select("id, name")
            .eq("owner_user_id", id);
          return {
            data: data as Array<{ id: string; name: string }> | null,
            error,
          };
        },
        getWorkspaceMemberships: async (id) => {
          const { data, error } = await adminClient
            .from("workspace_members")
            .select("id, workspace_id, user_id, role, status")
            .eq("user_id", id);
          return {
            data: data as UserDeletionMembershipRow[] | null,
            error,
          };
        },
        getApprovalRequestCount: async (id) => {
          const { count, error } = await adminClient
            .from("approval_requests")
            .select("id", { count: "exact", head: true })
            .eq("requester_user_id", id);
          return { count, error };
        },
        getApprovalDecisionCount: async (id) => {
          const { count, error } = await adminClient
            .from("approval_decisions")
            .select("id", { count: "exact", head: true })
            .eq("actor_user_id", id);
          return { count, error };
        },
        getOtherActiveOwnerCount: async (workspaceId, excludeUserId) => {
          const { count, error } = await adminClient
            .from("workspace_members")
            .select("id", { count: "exact", head: true })
            .eq("workspace_id", workspaceId)
            .eq("role", "owner")
            .eq("status", "active")
            .neq("user_id", excludeUserId);
          return { count, error };
        },
        getWorkspaceName: async (workspaceId) => {
          const { data, error } = await adminClient
            .from("workspaces")
            .select("name")
            .eq("id", workspaceId)
            .maybeSingle();
          return {
            data: data as { name?: string } | null,
            error,
          };
        },
      });
    },

    recordAudit: async (entry: UserDeletionAuditEntry) => {
      const { error } = await adminClient.from("platform_audit_logs").insert({
        actor_user_id: entry.actorUserId,
        actor_name_snapshot: entry.actorName,
        action: entry.action,
        target_type: "user",
        target_id: entry.targetUserId,
        target_label: entry.targetLabel,
        reason: entry.reason,
        metadata: entry.metadata,
      });
      if (error) {
        throw new Error(`Unable to record audit log: ${error.message}`);
      }
    },

    transferWorkspaceOwnership: async ({
      workspaceId,
      workspaceName,
      fromUserId,
      toUserId,
      reason,
    }): Promise<WorkspaceTransferSnapshot> => {
      if (!actorSupabase) {
        throw new Error(
          "Authenticated Super Admin session is required for workspace ownership transfer.",
        );
      }

      // 1. Capture pre-transfer workspace & actor membership state before calling the RPC.
      const [{ data: preWs, error: preWsErr }, { data: preMem, error: preMemErr }] =
        await Promise.all([
          adminClient
            .from("workspaces")
            .select("owner_user_id, type")
            .eq("id", workspaceId)
            .maybeSingle(),
          adminClient
            .from("workspace_members")
            .select("role, status")
            .eq("workspace_id", workspaceId)
            .eq("user_id", toUserId)
            .maybeSingle(),
        ]);

      if (preWsErr || !preWs || preMemErr) {
        throw new Error(
          `Failed to load pre-transfer state for ${workspaceName}: ${preWsErr?.message || preMemErr?.message || "Workspace not found"}`,
        );
      }

      const preTransferOwner = (preWs as { owner_user_id: string }).owner_user_id;
      const preTransferType = (preWs as { type: string }).type;
      const preMemRow = preMem as { role: string; status: string } | null;
      const preActorMembership =
        preMemRow ? { role: preMemRow.role, status: preMemRow.status } : null;

      let rpcErrorMsg: string | null = null;
      let rpcData: unknown = null;

      try {
        const { data, error } = await actorSupabase.rpc(
          "platform_transfer_workspace_ownership",
          {
            p_workspace_id: workspaceId,
            p_from_user_id: fromUserId,
            p_to_user_id: toUserId,
            p_reason: reason,
          },
        );
        if (error || !data) {
          rpcErrorMsg =
            error?.code === "42883" || error?.code === "PGRST202"
              ? "Workspace ownership transfer RPC migration (20261205000001) is not yet applied on this database."
              : error?.message || "Unable to transfer workspace ownership.";
        } else {
          rpcData = data;
        }
      } catch (err) {
        rpcErrorMsg =
          err instanceof Error ? err.message : "Transfer RPC transport error.";
      }

      // 2. If RPC failed or response was lost, re-read workspace state before deciding next action.
      if (rpcErrorMsg !== null) {
        let postWs: { owner_user_id: string } | null = null;
        let postWsErrMsg: string | null = null;
        try {
          const { data, error } = await adminClient
            .from("workspaces")
            .select("owner_user_id")
            .eq("id", workspaceId)
            .maybeSingle();
          if (error) {
            postWsErrMsg = error.message;
          } else {
            postWs = data as { owner_user_id: string } | null;
          }
        } catch (reReadErr) {
          postWsErrMsg =
            reReadErr instanceof Error
              ? reReadErr.message
              : "Verification read transport error";
        }

        if (postWsErrMsg || !postWs) {
          throw new ManualRecoveryRequiredError(
            `Transfer RPC failed for ${workspaceName} (${workspaceId}: ${rpcErrorMsg}) and post-failure ownership verification failed (${postWsErrMsg || "Workspace not found"}). Manual recovery is required.`,
          );
        }

        const postOwner = postWs.owner_user_id;
        if (postOwner === preTransferOwner) {
          throw new Error(
            `Failed to transfer ownership of ${workspaceName}: ${rpcErrorMsg}`,
          );
        }

        if (postOwner === toUserId) {
          // Transfer actually committed before response was lost: provide recoverable snapshot for rollback.
          throw new AmbiguousTransferError(
            `Transfer RPC response was lost for ${workspaceName} (${rpcErrorMsg}), but ownership changed to acting Super Admin; rolling back.`,
            {
              workspaceId,
              workspaceName,
              previousOwnerUserId: preTransferOwner,
              previousType: preTransferType,
              alreadyTransferred: false,
              previousActorMembership: preActorMembership,
            },
          );
        }

        throw new ManualRecoveryRequiredError(
          `Transfer RPC failed for ${workspaceName} (${workspaceId}: ${rpcErrorMsg}) and workspace owner is in an unexpected state. Manual recovery is required.`,
        );
      }

      const payload = rpcData as {
        already_transferred?: boolean;
        previous_owner_user_id?: string | null;
        previous_type?: string;
        previous_actor_role?: string | null;
        previous_actor_status?: string | null;
      };

      return {
        workspaceId,
        workspaceName,
        previousOwnerUserId: payload.already_transferred
          ? null
          : (payload.previous_owner_user_id ?? fromUserId),
        previousType: payload.previous_type,
        alreadyTransferred: Boolean(payload.already_transferred),
        previousActorMembership:
          payload.previous_actor_role && payload.previous_actor_status
            ? {
                role: payload.previous_actor_role,
                status: payload.previous_actor_status,
              }
            : null,
      };
    },

    verifyWorkspaceOwnershipTransfer: async ({
      workspaceId,
      expectedOwnerUserId,
      requireOwnerRowUpdate,
    }) => {
      const [{ data: wsRow, error: wsErr }, { data: memRow, error: memErr }] =
        await Promise.all([
          adminClient
            .from("workspaces")
            .select("owner_user_id")
            .eq("id", workspaceId)
            .maybeSingle(),
          adminClient
            .from("workspace_members")
            .select("role, status")
            .eq("workspace_id", workspaceId)
            .eq("user_id", expectedOwnerUserId)
            .maybeSingle(),
        ]);

      if (wsErr || memErr) return false;
      if (
        requireOwnerRowUpdate &&
        (wsRow as { owner_user_id?: string } | null)?.owner_user_id !==
          expectedOwnerUserId
      ) {
        return false;
      }

      const mem = memRow as { role?: string; status?: string } | null;
      return mem?.role === "owner" && mem?.status === "active";
    },

    rollbackWorkspaceTransfers: async (
      snapshots,
    ): Promise<WorkspaceRollbackResult> => {
      const eligible = snapshots.filter(
        (s) => !s.alreadyTransferred && Boolean(s.previousOwnerUserId),
      );
      if (!actorSupabase) {
        return {
          rolledBackWorkspaceIds: [],
          failed: eligible.map((s) => ({
            workspaceId: s.workspaceId,
            workspaceName: s.workspaceName,
            error:
              "Authenticated Super Admin session unavailable for workspace ownership rollback.",
          })),
        };
      }
      const rolledBackWorkspaceIds: string[] = [];
      const failed: WorkspaceRollbackFailure[] = [];
      for (let i = snapshots.length - 1; i >= 0; i--) {
        const snap = snapshots[i];
        if (snap.alreadyTransferred || !snap.previousOwnerUserId) continue;
        try {
          const { data, error } = await actorSupabase.rpc(
            "platform_rollback_workspace_ownership",
            {
              p_workspace_id: snap.workspaceId,
              p_restore_owner_user_id: snap.previousOwnerUserId,
              p_restore_type: snap.previousType ?? null,
              p_previous_actor_role: snap.previousActorMembership?.role ?? null,
              p_previous_actor_status:
                snap.previousActorMembership?.status ?? null,
              p_reason: "Rollback after failed permanent user deletion",
            },
          );
          const status = (data as { status?: string } | null)?.status;
          if (error || !data || status !== "rolled_back") {
            failed.push({
              workspaceId: snap.workspaceId,
              workspaceName: snap.workspaceName,
              error:
                error?.message || `unexpected RPC status (${status ?? "empty"})`,
            });
          } else {
            rolledBackWorkspaceIds.push(snap.workspaceId);
          }
        } catch (err) {
          failed.push({
            workspaceId: snap.workspaceId,
            workspaceName: snap.workspaceName,
            error:
              err instanceof Error ? err.message : "RPC transport error",
          });
        }
      }
      return { rolledBackWorkspaceIds, failed };
    },

    removeWorkspaceMemberships: async (userId: string) => {
      const { error } = await adminClient
        .from("workspace_members")
        .delete()
        .eq("user_id", userId);
      if (error) {
        throw new Error(
          `Failed to revoke workspace memberships: ${error.message}`,
        );
      }
    },

    restoreWorkspaceMemberships: async (
      rows: UserDeletionMembershipRow[],
    ) => {
      if (rows.length === 0) return;
      const payload = rows.map((r) => ({
        workspace_id: r.workspace_id,
        user_id: r.user_id,
        role: r.role,
        status: r.status,
      }));
      const { error } = await adminClient
        .from("workspace_members")
        .insert(payload);
      if (error) {
        throw new Error(
          `Failed to restore workspace memberships: ${error.message}`,
        );
      }
    },

    deleteAuthUser: async (userId: string) => {
      const { error } = await adminClient.auth.admin.deleteUser(userId);
      if (error) {
        return {
          ok: false,
          error: error.message,
          notFound: isAuthUserNotFoundError(
            error as SupabaseAuthErrorLike,
          ),
        };
      }
      return { ok: true };
    },

    verifyAuthUserAbsent: async (userId: string) => {
      const { data, error } = await adminClient.auth.admin.getUserById(userId);
      if (data?.user) return false;
      return isAuthUserNotFoundError(error as SupabaseAuthErrorLike | null);
    },

    cleanupOrphanedProfileIfPresent: async (userId: string) => {
      await adminClient.from("profiles").delete().eq("id", userId);
    },
  });

  if (result.status === "success") {
    revalidatePath("/super-admin");
  }

  return result;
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

const supportWorkspaceSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace identifier."),
  reason: z
    .string()
    .trim()
    .min(3, "Support reason must be at least 3 characters.")
    .max(500)
    .optional(),
});

export async function enterPlatformSupportWorkspaceAction(
  input: unknown,
): Promise<ActionResult<{ workspaceId: string; workspaceName: string; sessionId: string }>> {
  const parsed = supportWorkspaceSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const auth = await requirePlatformSuperAdminMutation("action");
  if (!auth.ok) {
    return { status: "error", message: auth.error };
  }

  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const publicCfg = getSupabasePublicConfig();
  if (!serviceRoleKey || !publicCfg) {
    return {
      status: "error",
      message: "Server support-session service is not configured.",
    };
  }

  const adminServiceClient = createClient(publicCfg.url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const reason = parsed.data.reason ?? "Platform support & administration";
  const { data: sessionData, error: rpcErr } = await adminServiceClient.rpc(
    "platform_start_support_session",
    {
      p_admin_user_id: auth.userId,
      p_workspace_id: parsed.data.workspaceId,
      p_reason: reason,
    },
  );

  if (rpcErr || !sessionData) {
    return { status: "error", message: formatPlatformDbError(rpcErr) };
  }

  const resObj = sessionData as {
    session_id?: string;
    workspace_id?: string;
    workspace_name?: string;
    token?: string;
  };

  if (!resObj.token || !resObj.session_id) {
    return {
      status: "error",
      message: "Unable to initialize verified platform support session.",
    };
  }

  const workspaceName = String(resObj.workspace_name ?? "Customer Workspace");

  const isProd = process.env.NODE_ENV === "production";
  const cookieStore = await cookies();
  cookieStore.set(SUPPORT_TOKEN_COOKIE_NAME, resObj.token, {
    httpOnly: true,
    secure: isProd,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 30,
  });
  cookieStore.set(SUPPORT_WORKSPACE_COOKIE_NAME, parsed.data.workspaceId, {
    httpOnly: true,
    secure: isProd,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 30,
  });
  cookieStore.set(WORKSPACE_COOKIE_NAME, parsed.data.workspaceId, {
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });

  revalidatePath("/", "layout");
  return {
    status: "success",
    message: `Opened ${workspaceName} with Full Admin Access.`,
    data: {
      workspaceId: parsed.data.workspaceId,
      workspaceName,
      sessionId: resObj.session_id,
    },
  };
}

export async function exitPlatformSupportWorkspaceAction(): Promise<
  ActionResult<{ revoked: boolean }>
> {
  const auth = await requirePlatformSuperAdminMutation("action");
  if (!auth.ok) {
    return { status: "error", message: auth.error };
  }

  const { data, error } = await auth.supabase.rpc("platform_end_support_session", {
    p_reason: "Returned to Platform Control",
  });

  if (error) {
    // Keep cookies intact when revocation fails so client state never misrepresents DB state
    return { status: "error", message: formatPlatformDbError(error) };
  }

  const revoked = (data as { revoked?: boolean } | null)?.revoked === true;

  const cookieStore = await cookies();
  cookieStore.delete(SUPPORT_TOKEN_COOKIE_NAME);
  cookieStore.delete(SUPPORT_WORKSPACE_COOKIE_NAME);
  cookieStore.set(WORKSPACE_COOKIE_NAME, "all-companies", {
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });

  revalidatePath("/", "layout");
  if (!revoked) {
    return {
      status: "success",
      message:
        "No active support session was found (already ended or expired). Returned to Platform Control.",
      data: { revoked: false },
    };
  }

  return {
    status: "success",
    message: "Support session ended and returned to Platform Control.",
    data: { revoked: true },
  };
}

const supportManageMemberSchema = z.object({
  workspaceId: z.string().uuid(),
  targetUserId: z.string().uuid(),
  role: z.enum(["owner", "admin", "member", "viewer"]),
  status: z.enum(["active", "invited", "suspended"]),
  reason: z.string().trim().min(3, "Reason must be at least 3 characters.").max(500),
});

export async function manageWorkspaceMemberInSupportAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = supportManageMemberSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const auth = await requirePlatformSuperAdminMutation("action");
  if (!auth.ok) {
    return { status: "error", message: auth.error };
  }

  const { error } = await auth.supabase.rpc(
    "platform_support_manage_workspace_member",
    {
      p_workspace_id: parsed.data.workspaceId,
      p_target_user_id: parsed.data.targetUserId,
      p_role: parsed.data.role,
      p_status: parsed.data.status,
      p_reason: parsed.data.reason,
    },
  );

  if (error) {
    return { status: "error", message: formatPlatformDbError(error) };
  }

  revalidatePath("/", "layout");
  return { status: "success", message: "Workspace membership updated." };
}

const supportRemoveMemberSchema = z.object({
  workspaceId: z.string().uuid(),
  targetUserId: z.string().uuid(),
  reason: z.string().trim().min(3, "Reason must be at least 3 characters.").max(500),
});

export async function removeWorkspaceMemberInSupportAction(
  input: unknown,
): Promise<ActionResult> {
  const parsed = supportRemoveMemberSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const auth = await requirePlatformSuperAdminMutation("action");
  if (!auth.ok) {
    return { status: "error", message: auth.error };
  }

  const { error } = await auth.supabase.rpc(
    "platform_support_remove_workspace_member",
    {
      p_workspace_id: parsed.data.workspaceId,
      p_target_user_id: parsed.data.targetUserId,
      p_reason: parsed.data.reason,
    },
  );

  if (error) {
    return { status: "error", message: formatPlatformDbError(error) };
  }

  revalidatePath("/", "layout");
  return { status: "success", message: "Workspace member removed." };
}

const supportInviteMemberSchema = z.object({
  workspaceId: z.string().uuid(),
  email: z.string().trim().email("Valid email address is required."),
  role: z.enum(["admin", "member", "viewer"]),
  reason: z.string().trim().min(3, "Reason must be at least 3 characters.").max(500),
  resend: z.boolean().optional(),
});

const supportResendInviteSchema = z.object({
  workspaceId: z.string().uuid(),
  email: z.string().trim().email("Valid email address is required."),
  reason: z
    .string()
    .trim()
    .min(3, "Reason must be at least 3 characters.")
    .max(500)
    .optional(),
});

export type InviteDeliveryKind = "invitation_email" | "sign_in_link";

export type ProviderErrorCategory =
  | "rate_limited"
  | "already_registered"
  | "invalid_recipient"
  | "provider_unavailable"
  | "delivery_failed";

function categorizeAuthProviderError(message: string): ProviderErrorCategory {
  if (/rate[\s_-]?limit|too many requests|over_email_send_rate_limit/i.test(message)) {
    return "rate_limited";
  }
  if (/already\s+(?:been\s+)?registered|email_exists/i.test(message)) {
    return "already_registered";
  }
  if (/invalid\s+email|recipient|unable to validate email/i.test(message)) {
    return "invalid_recipient";
  }
  if (/timeout|unavailable|502|503|504|network|smtp/i.test(message)) {
    return "provider_unavailable";
  }
  return "delivery_failed";
}

export interface InviteMemberActionData {
  userId: string;
  deliveryId: string;
  supportSessionId: string;
  resent: boolean;
  previousOutcomeUnknown: boolean;
  deliveryKind: InviteDeliveryKind;
  attemptedAt: string;
  providerAcceptedAt: string;
}

export interface InvitationDeliverySummary {
  id: string;
  normalizedEmail: string;
  deliveryType: InviteDeliveryKind;
  deliveryStatus: "pending" | "sent" | "failed" | "unknown";
  attemptedAt: string;
  leaseExpiresAt: string;
  staleRecoveredAt: string | null;
  providerAcceptedAt: string | null;
  providerErrorCategory: string | null;
  supportSessionId: string;
  isResend: boolean;
}

export async function listWorkspaceInvitationDeliveriesAction(
  workspaceId: string,
  email?: string,
): Promise<ActionResult<InvitationDeliverySummary[]>> {
  const parsedWs = z.string().uuid().safeParse(workspaceId);
  if (!parsedWs.success) {
    return { status: "error", message: "Invalid workspace identifier." };
  }

  const auth = await requirePlatformSuperAdminMutation("action");
  if (!auth.ok) {
    return { status: "error", message: auth.error };
  }

  const { data, error } = await auth.supabase.rpc(
    "platform_list_invitation_deliveries",
    {
      p_workspace_id: parsedWs.data,
      p_email: email?.trim() || null,
    },
  );
  if (error) {
    return { status: "error", message: formatPlatformDbError(error) };
  }

  const rows = (Array.isArray(data) ? data : []) as Record<string, unknown>[];
  return {
    status: "success",
    data: rows.map((row) => ({
      id: String(row.id ?? ""),
      normalizedEmail: String(row.normalized_email ?? ""),
      deliveryType:
        row.delivery_type === "sign_in_link" ? "sign_in_link" : "invitation_email",
      deliveryStatus:
        row.delivery_status === "sent" ||
        row.delivery_status === "failed" ||
        row.delivery_status === "unknown"
          ? row.delivery_status
          : "pending",
      attemptedAt: String(row.attempted_at ?? ""),
      leaseExpiresAt: String(row.lease_expires_at ?? ""),
      staleRecoveredAt:
        typeof row.stale_recovered_at === "string" ? row.stale_recovered_at : null,
      providerAcceptedAt:
        typeof row.provider_accepted_at === "string" ? row.provider_accepted_at : null,
      providerErrorCategory:
        typeof row.provider_error_category === "string"
          ? row.provider_error_category
          : null,
      supportSessionId: String(row.support_session_id ?? ""),
      isResend: Boolean(row.is_resend),
    })),
  };
}

export async function resendWorkspaceInvitationInSupportAction(
  input: unknown,
): Promise<ActionResult<InviteMemberActionData>> {
  const parsed = supportResendInviteSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  return inviteWorkspaceMemberInSupportAction({
    workspaceId: parsed.data.workspaceId,
    email: parsed.data.email,
    role: "member",
    reason: parsed.data.reason ?? "Resend pending workspace invitation",
    resend: true,
  });
}

export async function inviteWorkspaceMemberInSupportAction(
  input: unknown,
): Promise<ActionResult<InviteMemberActionData>> {
  const parsed = supportInviteMemberSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const auth = await requirePlatformSuperAdminMutation("action");
  if (!auth.ok) {
    return { status: "error", message: auth.error };
  }

  const { data: verifyData } = await auth.supabase.rpc(
    "platform_verify_active_support_session",
    { p_workspace_id: parsed.data.workspaceId },
  );
  if ((verifyData as { active?: boolean } | null)?.active !== true) {
    return {
      status: "error",
      message: "An active verified support session is required to invite members.",
    };
  }

  const normalizedEmail = parsed.data.email.toLowerCase();
  const isResendRequest = parsed.data.resend === true;

  // Check existing workspace membership across all pages BEFORE triggering any Auth email
  const { member: matchedMember, error: membersErr } =
    await findWorkspaceMemberByEmail(
      async (page, pageSize) =>
        await auth.supabase.rpc("platform_list_workspace_members", {
          p_workspace_id: parsed.data.workspaceId,
          p_page: page,
          p_page_size: pageSize,
        }),
      normalizedEmail,
    );
  if (membersErr) {
    return { status: "error", message: formatPlatformDbError(membersErr) };
  }

  if (matchedMember) {
    if (matchedMember.memberStatus === "active") {
      return {
        status: "error",
        message: "User is already an active member of this workspace.",
      };
    }
    if (matchedMember.memberStatus === "suspended") {
      return {
        status: "error",
        message:
          "User membership is currently suspended; reactivate via member management instead of inviting.",
      };
    }
    if (matchedMember.memberStatus !== "invited") {
      return {
        status: "error",
        message: "User already has an existing membership record in this workspace.",
      };
    }
    if (!isResendRequest) {
      return {
        status: "error",
        message:
          "User already has a pending invitation in this workspace. Use resend to retry email delivery.",
      };
    }
  } else if (isResendRequest) {
    return {
      status: "error",
      message: "No pending invitation was found for this email in the selected workspace.",
    };
  }

  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const publicCfg = getSupabasePublicConfig();
  if (!serviceRoleKey || !publicCfg) {
    return {
      status: "error",
      message: "Server Auth invitation service is not configured.",
    };
  }

  const adminAuthClient = createClient(publicCfg.url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Paginate through all Auth users rather than inspecting only page 1
  const perPage = 1000;
  let page = 1;
  let existingAuthUser: {
    id: string;
    email?: string;
    email_confirmed_at?: string | null;
    last_sign_in_at?: string | null;
  } | null = null;

  while (true) {
    const listRes = await adminAuthClient.auth.admin.listUsers({ page, perPage });
    if (listRes.error) {
      return {
        status: "error",
        message: `Unable to look up Auth user records: ${listRes.error.message}`,
      };
    }

    const pageUsers = listRes.data?.users ?? [];
    const found = pageUsers.find((u) => u.email?.toLowerCase() === normalizedEmail);
    if (found) {
      existingAuthUser = found;
      break;
    }

    const nextPage = (listRes.data as { nextPage?: number | null } | undefined)?.nextPage;
    if (pageUsers.length < perPage || nextPage === null) {
      break;
    }
    page = typeof nextPage === "number" && nextPage > page ? nextPage : page + 1;
  }

  let targetUserId: string | null = existingAuthUser?.id ?? matchedMember?.userId ?? null;
  let needsOnboardingInvite = Boolean(
    existingAuthUser && !existingAuthUser.email_confirmed_at && !existingAuthUser.last_sign_in_at,
  );

  // Create unconfirmed Auth user WITHOUT sending email before DB membership succeeds
  if (!targetUserId) {
    const createRes = await adminAuthClient.auth.admin.createUser({
      email: normalizedEmail,
      email_confirm: false,
    });
    if (createRes.error || !createRes.data?.user?.id) {
      return {
        status: "error",
        message: createRes.error?.message ?? "Unable to provision Auth user record.",
      };
    }
    targetUserId = createRes.data.user.id;
    needsOnboardingInvite = true;
  }

  const isExistingInvitedResend = matchedMember?.memberStatus === "invited" && isResendRequest;

  // Preserve existing invitation role & audit history on resend; only insert membership on initial invite
  if (!isExistingInvitedResend) {
    const { error: rpcErr } = await auth.supabase.rpc(
      "platform_support_invite_workspace_member",
      {
        p_workspace_id: parsed.data.workspaceId,
        p_target_user_id: targetUserId,
        p_role: parsed.data.role,
        p_reason: parsed.data.reason,
      },
    );

    if (rpcErr) {
      return { status: "error", message: formatPlatformDbError(rpcErr) };
    }
  }

  const initialDeliveryKind: InviteDeliveryKind = needsOnboardingInvite
    ? "invitation_email"
    : "sign_in_link";

  // Atomically reserve delivery attempt & enforce persistent 60s DB cooldown across serverless instances
  const { data: beginData, error: beginErr } = await auth.supabase.rpc(
    "platform_begin_invitation_delivery",
    {
      p_workspace_id: parsed.data.workspaceId,
      p_target_user_id: targetUserId,
      p_email: normalizedEmail,
      p_delivery_type: initialDeliveryKind,
      p_is_resend: isExistingInvitedResend,
    },
  );

  if (beginErr || !beginData) {
    return { status: "error", message: formatPlatformDbError(beginErr) };
  }

  const beginObj = beginData as {
    delivery_id?: string;
    support_session_id?: string;
    attempted_at?: string;
    previous_outcome_unknown?: boolean;
    role?: string;
  };
  const deliveryId = String(beginObj.delivery_id ?? "");
  const supportSessionId = String(beginObj.support_session_id ?? "");
  const attemptedAt = String(beginObj.attempted_at ?? new Date().toISOString());
  const previousOutcomeUnknown = Boolean(beginObj.previous_outcome_unknown);

  // Send Auth email ONLY after DB membership + atomic delivery reservation succeed
  let deliveryKind: InviteDeliveryKind = initialDeliveryKind;
  let notificationError: { message: string } | null = null;

  if (needsOnboardingInvite) {
    const inviteRes = await adminAuthClient.auth.admin.inviteUserByEmail(normalizedEmail);
    if (inviteRes.error) {
      const alreadyRegistered = /already\s+(?:been\s+)?registered|email_exists/i.test(
        inviteRes.error.message,
      );
      if (alreadyRegistered) {
        deliveryKind = "sign_in_link";
        const otpRes = await adminAuthClient.auth.signInWithOtp({
          email: normalizedEmail,
          options: { shouldCreateUser: false },
        });
        notificationError = otpRes.error;
      } else {
        notificationError = inviteRes.error;
      }
    }
  } else {
    const otpRes = await adminAuthClient.auth.signInWithOtp({
      email: normalizedEmail,
      options: { shouldCreateUser: false },
    });
    notificationError = otpRes.error;
  }

  // Finalize delivery using server-only service_role capability bound to initiating admin
  const { data: completeData, error: completeErr } = await adminAuthClient.rpc(
    "platform_complete_invitation_delivery",
    {
      p_delivery_id: deliveryId,
      p_requested_by_user_id: auth.userId,
      p_succeeded: !notificationError,
      p_delivery_type: deliveryKind,
      p_error_category: notificationError
        ? categorizeAuthProviderError(notificationError.message)
        : null,
    },
  );

  if (notificationError) {
    return {
      status: "error",
      message: `Workspace membership is pending (invited), but sending the ${
        deliveryKind === "invitation_email" ? "invitation email" : "passwordless sign-in link"
      } failed (${categorizeAuthProviderError(notificationError.message)}). Retry with resend after cooldown.`,
    };
  }

  if (completeErr) {
    return { status: "error", message: formatPlatformDbError(completeErr) };
  }

  const providerAcceptedAt = String(
    (completeData as { provider_accepted_at?: string } | null)?.provider_accepted_at ??
      new Date().toISOString(),
  );
  const effectiveRole = beginObj.role ?? matchedMember?.role ?? parsed.data.role;
  const unknownWarningPrefix = previousOutcomeUnknown
    ? "Warning: the previous delivery outcome could not be determined (provider response timed out). "
    : "";
  revalidatePath("/", "layout");

  if (deliveryKind === "sign_in_link") {
    return {
      status: "success",
      message: `${unknownWarningPrefix}${
        isExistingInvitedResend
          ? `Resent passwordless sign-in link to existing account ${parsed.data.email} (existing role: ${effectiveRole}). Membership remains invited until accepted.`
          : `Added ${parsed.data.email} as ${effectiveRole} (invited) and sent a passwordless sign-in link to this existing confirmed account. Membership remains invited until accepted.`
      }`,
      data: {
        userId: targetUserId,
        deliveryId,
        supportSessionId,
        resent: isExistingInvitedResend,
        previousOutcomeUnknown,
        deliveryKind,
        attemptedAt,
        providerAcceptedAt,
      },
    };
  }

  return {
    status: "success",
    message: `${unknownWarningPrefix}${
      isExistingInvitedResend
        ? `Resent invitation email to ${parsed.data.email} (existing role: ${effectiveRole}). Membership remains invited until accepted.`
        : `Invited ${parsed.data.email} as ${effectiveRole} and sent an invitation email. Membership remains invited until accepted.`
    }`,
    data: {
      userId: targetUserId,
      deliveryId,
      supportSessionId,
      resent: isExistingInvitedResend,
      previousOutcomeUnknown,
      deliveryKind,
      attemptedAt,
      providerAcceptedAt,
    },
  };
}

function getServiceRoleAdminClient() {
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const publicCfg = getSupabasePublicConfig();
  if (!serviceRoleKey || !publicCfg) return null;
  return {
    publicCfg,
    client: createClient(publicCfg.url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    }),
  };
}

async function findAuthUserByEmail(
  adminAuthClient: NonNullable<ReturnType<typeof getServiceRoleAdminClient>>["client"],
  normalizedEmail: string,
): Promise<{
  user: {
    id: string;
    email?: string;
    email_confirmed_at?: string | null;
    last_sign_in_at?: string | null;
  } | null;
  error: string | null;
}> {
  const perPage = 1000;
  let page = 1;
  while (true) {
    const listRes = await adminAuthClient.auth.admin.listUsers({ page, perPage });
    if (listRes.error) {
      return {
        user: null,
        error: `Unable to look up Auth user records: ${listRes.error.message}`,
      };
    }
    const pageUsers = listRes.data?.users ?? [];
    const found = pageUsers.find((u) => u.email?.toLowerCase() === normalizedEmail);
    if (found) {
      return { user: found, error: null };
    }
    const nextPage = (listRes.data as { nextPage?: number | null } | undefined)?.nextPage;
    if (pageUsers.length < perPage || nextPage === null) {
      break;
    }
    page = typeof nextPage === "number" && nextPage > page ? nextPage : page + 1;
  }
  return { user: null, error: null };
}

const createPlatformUserSchema = z
  .object({
    fullName: z.string().trim().min(1, "Full name is required.").max(120),
    email: z.string().trim().email("Valid email address is required."),
    password: z
      .string()
      .min(12, "Password needs at least 12 characters.")
      .max(256, "Password must be 256 characters or fewer."),
    confirmPassword: z
      .string()
      .min(12, "Password needs at least 12 characters.")
      .max(256),
    reason: z
      .string()
      .trim()
      .min(3, "Reason must be at least 3 characters.")
      .max(500)
      .optional(),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords do not match.",
    path: ["confirmPassword"],
  });

export async function createPlatformUserAction(
  input: unknown,
): Promise<
  ActionResult<{
    userId: string;
    email: string;
  }>
> {
  const parsed = createPlatformUserSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const auth = await requirePlatformSuperAdminMutation("action");
  if (!auth.ok) {
    return { status: "error", message: auth.error };
  }

  const adminSvc = getServiceRoleAdminClient();
  if (!adminSvc) {
    return {
      status: "error",
      message: "Server Auth Admin service (SUPABASE_SERVICE_ROLE_KEY) is not configured.",
    };
  }

  const normalizedEmail = parsed.data.email.toLowerCase();
  const lookup = await findAuthUserByEmail(adminSvc.client, normalizedEmail);
  if (lookup.error) {
    return { status: "error", message: lookup.error };
  }
  if (lookup.user) {
    return {
      status: "error",
      message:
        "An account with this email already exists. Open the existing user to manage their profile or account status.",
    };
  }

  const createRes = await adminSvc.client.auth.admin.createUser({
    email: normalizedEmail,
    password: parsed.data.password,
    email_confirm: true,
    user_metadata: { full_name: parsed.data.fullName },
  });

  if (createRes.error || !createRes.data?.user?.id) {
    return {
      status: "error",
      message: createRes.error?.message ?? "Unable to create Supabase Auth account.",
    };
  }

  const newUserId = createRes.data.user.id;
  const reason = parsed.data.reason ?? "Provisioned user directly via Platform Super Admin";

  // Customers always start active with zero company memberships and create their own company on first login
  const { error: rpcErr } = await auth.supabase.rpc("platform_provision_user", {
    p_user_id: newUserId,
    p_full_name: parsed.data.fullName,
    p_account_status: "active",
    p_memberships: [],
    p_reason: reason,
  });

  if (rpcErr) {
    // Fail-closed: ban the unprovisioned Auth user non-destructively if DB provisioning fails
    const banRes = await applyFailClosedAuthBan(adminSvc.client.auth.admin, newUserId);
    if (!banRes.ok) {
      return {
        status: "error",
        message: `CRITICAL: Database provisioning failed (${formatPlatformDbError(rpcErr)}) AND fail-closed Auth suspension failed for user ${newUserId} (${banRes.errorMessage}). Suspend or ban Auth user ${newUserId} immediately.`,
      };
    }
    return {
      status: "error",
      message: `${formatPlatformDbError(rpcErr)} (Orphan Auth user ${newUserId} was suspended fail-closed.)`,
    };
  }

  revalidatePath("/super-admin");
  return {
    status: "success",
    message: `Created active login account for ${normalizedEmail}. The user can sign in immediately and set up their company.`,
    data: {
      userId: newUserId,
      email: normalizedEmail,
    },
  };
}

const updateUserProfileSchema = z.object({
  userId: z.string().uuid("Invalid user identifier."),
  fullName: z.string().trim().min(1, "Full name is required.").max(120),
  reason: z.string().trim().min(3, "Reason must be at least 3 characters.").max(500),
});

export async function updatePlatformUserProfileAction(
  input: unknown,
): Promise<ActionResult<{ userId: string; fullName: string }>> {
  const parsed = updateUserProfileSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const auth = await requirePlatformSuperAdminMutation("action");
  if (!auth.ok) {
    return { status: "error", message: auth.error };
  }

  const { error } = await auth.supabase.rpc("platform_update_user_profile", {
    p_target_user_id: parsed.data.userId,
    p_full_name: parsed.data.fullName,
    p_reason: parsed.data.reason,
  });
  if (error) {
    return { status: "error", message: formatPlatformDbError(error) };
  }

  const adminSvc = getServiceRoleAdminClient();
  if (adminSvc) {
    await adminSvc.client.auth.admin
      .updateUserById(parsed.data.userId, {
        user_metadata: { full_name: parsed.data.fullName },
      })
      .catch(() => undefined);
  }

  revalidatePath("/super-admin");
  revalidatePath(`/super-admin/users/${parsed.data.userId}`);
  return {
    status: "success",
    message: "User profile updated.",
    data: { userId: parsed.data.userId, fullName: parsed.data.fullName },
  };
}

const assignWorkspaceMemberSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace identifier."),
  targetUserId: z.string().uuid("Invalid user identifier."),
  role: z.enum(["owner", "admin", "member", "viewer"]),
  status: z.enum(["active", "invited", "suspended"]).default("active"),
  reason: z.string().trim().min(3, "Reason must be at least 3 characters.").max(500),
});

export async function assignWorkspaceMemberAction(
  input: unknown,
): Promise<ActionResult<{ workspaceId: string; userId: string; role: string; status: string }>> {
  const parsed = assignWorkspaceMemberSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const auth = await requirePlatformSuperAdminMutation("action");
  if (!auth.ok) {
    return { status: "error", message: auth.error };
  }

  const { error } = await auth.supabase.rpc("platform_admin_assign_workspace_member", {
    p_workspace_id: parsed.data.workspaceId,
    p_target_user_id: parsed.data.targetUserId,
    p_role: parsed.data.role,
    p_status: parsed.data.status,
    p_reason: parsed.data.reason,
  });

  if (error) {
    return { status: "error", message: formatPlatformDbError(error) };
  }

  revalidatePath("/super-admin");
  revalidatePath(`/super-admin/users/${parsed.data.targetUserId}`);
  revalidatePath(`/super-admin/workspaces/${parsed.data.workspaceId}`);
  return {
    status: "success",
    message: "Workspace membership updated.",
    data: {
      workspaceId: parsed.data.workspaceId,
      userId: parsed.data.targetUserId,
      role: parsed.data.role,
      status: parsed.data.status,
    },
  };
}

const removeWorkspaceMemberDirectSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace identifier."),
  targetUserId: z.string().uuid("Invalid user identifier."),
  reason: z.string().trim().min(3, "Reason must be at least 3 characters.").max(500),
});

export async function removeWorkspaceMemberAction(
  input: unknown,
): Promise<ActionResult<{ workspaceId: string; userId: string }>> {
  const parsed = removeWorkspaceMemberDirectSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const auth = await requirePlatformSuperAdminMutation("action");
  if (!auth.ok) {
    return { status: "error", message: auth.error };
  }

  const { error } = await auth.supabase.rpc("platform_admin_remove_workspace_member", {
    p_workspace_id: parsed.data.workspaceId,
    p_target_user_id: parsed.data.targetUserId,
    p_reason: parsed.data.reason,
  });

  if (error) {
    return { status: "error", message: formatPlatformDbError(error) };
  }

  revalidatePath("/super-admin");
  revalidatePath(`/super-admin/users/${parsed.data.targetUserId}`);
  revalidatePath(`/super-admin/workspaces/${parsed.data.workspaceId}`);
  return {
    status: "success",
    message: "User removed from workspace.",
    data: {
      workspaceId: parsed.data.workspaceId,
      userId: parsed.data.targetUserId,
    },
  };
}

const userAuthEmailActionSchema = z.object({
  userId: z.string().uuid("Invalid user identifier."),
  reason: z.string().trim().min(3, "Reason must be at least 3 characters.").max(500),
});

export async function sendUserPasswordResetAction(
  input: unknown,
): Promise<ActionResult<{ email: string }>> {
  const parsed = userAuthEmailActionSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const auth = await requirePlatformSuperAdminMutation("action");
  if (!auth.ok) {
    return { status: "error", message: auth.error };
  }

  const adminSvc = getServiceRoleAdminClient();
  if (!adminSvc) {
    return {
      status: "error",
      message: "Server Auth Admin service (SUPABASE_SERVICE_ROLE_KEY) is not configured.",
    };
  }

  const userRes = await adminSvc.client.auth.admin.getUserById(parsed.data.userId);
  const email = userRes.data?.user?.email;
  if (userRes.error || !email) {
    return { status: "error", message: "Unable to resolve user email in Auth." };
  }

  const resetRes = await adminSvc.client.auth.resetPasswordForEmail(email);
  if (resetRes.error) {
    return { status: "error", message: resetRes.error.message };
  }

  await auth.supabase.rpc("platform_record_auth_admin_audit", {
    p_target_user_id: parsed.data.userId,
    p_action: "password_reset_sent",
    p_reason: parsed.data.reason,
    p_metadata: { email },
  });

  revalidatePath(`/super-admin/users/${parsed.data.userId}`);
  return {
    status: "success",
    message: `Password reset email sent to ${email}.`,
    data: { email },
  };
}

export async function resendUserAccountInviteAction(
  input: unknown,
): Promise<ActionResult<{ email: string; method: "invitation_email" | "sign_in_link" }>> {
  const parsed = userAuthEmailActionSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const auth = await requirePlatformSuperAdminMutation("action");
  if (!auth.ok) {
    return { status: "error", message: auth.error };
  }

  const adminSvc = getServiceRoleAdminClient();
  if (!adminSvc) {
    return {
      status: "error",
      message: "Server Auth Admin service (SUPABASE_SERVICE_ROLE_KEY) is not configured.",
    };
  }

  const userRes = await adminSvc.client.auth.admin.getUserById(parsed.data.userId);
  const targetUser = userRes.data?.user;
  if (userRes.error || !targetUser?.email) {
    return { status: "error", message: "Unable to resolve user email in Auth." };
  }

  let method: "invitation_email" | "sign_in_link" = "invitation_email";
  if (!targetUser.email_confirmed_at && !targetUser.last_sign_in_at) {
    const inviteRes = await adminSvc.client.auth.admin.inviteUserByEmail(targetUser.email);
    if (inviteRes.error) {
      if (/already\s+(?:been\s+)?registered|email_exists/i.test(inviteRes.error.message)) {
        method = "sign_in_link";
        const otpRes = await adminSvc.client.auth.signInWithOtp({
          email: targetUser.email,
          options: { shouldCreateUser: false },
        });
        if (otpRes.error) {
          return { status: "error", message: otpRes.error.message };
        }
      } else {
        return { status: "error", message: inviteRes.error.message };
      }
    }
  } else {
    method = "sign_in_link";
    const otpRes = await adminSvc.client.auth.signInWithOtp({
      email: targetUser.email,
      options: { shouldCreateUser: false },
    });
    if (otpRes.error) {
      return { status: "error", message: otpRes.error.message };
    }
  }

  await auth.supabase.rpc("platform_record_auth_admin_audit", {
    p_target_user_id: parsed.data.userId,
    p_action: "user_invitation_resent",
    p_reason: parsed.data.reason,
    p_metadata: { email: targetUser.email, method },
  });

  revalidatePath(`/super-admin/users/${parsed.data.userId}`);
  return {
    status: "success",
    message:
      method === "invitation_email"
        ? `Account invitation resent to ${targetUser.email}.`
        : `Passwordless sign-in link sent to ${targetUser.email}.`,
    data: { email: targetUser.email, method },
  };
}

const createPlatformWorkspaceSchema = z.object({
  name: z.string().trim().min(1, "Workspace name is required.").max(120),
  type: z.enum(["company", "personal"]).default("company"),
  businessType: z.string().trim().max(80).optional(),
  ownerUserId: z.string().uuid("Initial owner is required."),
  adminUserId: z.string().uuid().optional().nullable(),
  initialInvites: z
    .array(
      z.object({
        email: z.string().trim().email("Each invitee must have a valid email address."),
        role: z.enum(["admin", "member", "viewer"]).default("member"),
      }),
    )
    .default([]),
  reason: z.string().trim().min(3, "Reason must be at least 3 characters.").max(500).optional(),
});

export async function createPlatformWorkspaceAction(
  input: unknown,
): Promise<ActionResult<{ workspaceId: string; name: string; invitedCount: number }>> {
  const parsed = createPlatformWorkspaceSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const auth = await requirePlatformSuperAdminMutation("action");
  if (!auth.ok) {
    return { status: "error", message: auth.error };
  }

  const reason = parsed.data.reason ?? "Created workspace via Platform Super Admin";
  const { data, error } = await auth.supabase.rpc("platform_create_workspace", {
    p_name: parsed.data.name,
    p_type: parsed.data.type,
    p_business_type: parsed.data.businessType?.trim() || null,
    p_owner_user_id: parsed.data.ownerUserId,
    p_admin_user_id: parsed.data.adminUserId || null,
    p_reason: reason,
  });

  if (error || !data) {
    return { status: "error", message: formatPlatformDbError(error) };
  }

  const workspaceId = String((data as { workspace_id?: string }).workspace_id ?? "");
  let invitedCount = 0;
  const inviteWarnings: string[] = [];

  if (workspaceId && parsed.data.initialInvites.length > 0) {
    const adminSvc = getServiceRoleAdminClient();
    if (!adminSvc) {
      inviteWarnings.push("SUPABASE_SERVICE_ROLE_KEY not configured for initial invitations.");
    } else {
      for (const inv of parsed.data.initialInvites) {
        const normalizedEmail = inv.email.toLowerCase();
        const lookup = await findAuthUserByEmail(adminSvc.client, normalizedEmail);
        let inviteUserId = lookup.user?.id ?? null;
        let isNewUnconfirmed = Boolean(
          lookup.user && !lookup.user.email_confirmed_at && !lookup.user.last_sign_in_at,
        );

        if (!inviteUserId) {
          const createRes = await adminSvc.client.auth.admin.createUser({
            email: normalizedEmail,
            email_confirm: false,
          });
          if (createRes.error || !createRes.data?.user?.id) {
            inviteWarnings.push(`${normalizedEmail}: ${createRes.error?.message ?? "Auth error"}`);
            continue;
          }
          inviteUserId = createRes.data.user.id;
          isNewUnconfirmed = true;
        }

        const { error: assignErr } = await auth.supabase.rpc(
          "platform_admin_assign_workspace_member",
          {
            p_workspace_id: workspaceId,
            p_target_user_id: inviteUserId,
            p_role: inv.role,
            p_status: "invited",
            p_reason: `Initial workspace invitation (${reason})`,
          },
        );
        if (assignErr) {
          inviteWarnings.push(`${normalizedEmail}: ${assignErr.message}`);
          continue;
        }

        if (isNewUnconfirmed) {
          await adminSvc.client.auth.admin.inviteUserByEmail(normalizedEmail).catch(() => undefined);
        } else {
          await adminSvc.client.auth
            .signInWithOtp({ email: normalizedEmail, options: { shouldCreateUser: false } })
            .catch(() => undefined);
        }
        invitedCount += 1;
      }
    }
  }

  revalidatePath("/super-admin");
  const warningSuffix =
    inviteWarnings.length > 0 ? ` (Warnings: ${inviteWarnings.join("; ")})` : "";
  return {
    status: "success",
    message: `Workspace "${parsed.data.name}" created${
      invitedCount > 0 ? ` with ${invitedCount} initial invitation(s)` : ""
    }.${warningSuffix}`,
    data: { workspaceId, name: parsed.data.name, invitedCount },
  };
}

const updatePlatformWorkspaceSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace identifier."),
  name: z.string().trim().min(1, "Workspace name is required.").max(120),
  businessType: z.string().trim().max(80).optional().nullable(),
  reason: z.string().trim().min(3, "Reason must be at least 3 characters.").max(500),
});

export async function updatePlatformWorkspaceAction(
  input: unknown,
): Promise<ActionResult<{ workspaceId: string; name: string }>> {
  const parsed = updatePlatformWorkspaceSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", message: formatZodError(parsed.error) };
  }

  const auth = await requirePlatformSuperAdminMutation("action");
  if (!auth.ok) {
    return { status: "error", message: auth.error };
  }

  const { error } = await auth.supabase.rpc("platform_update_workspace", {
    p_workspace_id: parsed.data.workspaceId,
    p_name: parsed.data.name,
    p_business_type: parsed.data.businessType?.trim() || null,
    p_reason: parsed.data.reason,
  });

  if (error) {
    return { status: "error", message: formatPlatformDbError(error) };
  }

  revalidatePath("/super-admin");
  revalidatePath(`/super-admin/workspaces/${parsed.data.workspaceId}`);
  return {
    status: "success",
    message: "Workspace details updated.",
    data: { workspaceId: parsed.data.workspaceId, name: parsed.data.name },
  };
}


