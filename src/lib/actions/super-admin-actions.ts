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
  findWorkspaceMemberByEmail,
  SUPPORT_TOKEN_COOKIE_NAME,
} from "@/lib/super-admin/super-admin-utils";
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

