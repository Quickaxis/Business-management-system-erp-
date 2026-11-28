import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { isMissingRelationOrFunctionError } from "@/lib/data/query-error-utils";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { createSupabaseActionClient } from "@/lib/supabase/action";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { evaluatePlatformSuperAdminAccess } from "@/lib/super-admin/super-admin-utils";

export interface PlatformAdminSessionIdentity {
  userId: string;
  email: string;
  fullName: string;
  role: "super_admin";
}

function isMissingPlatformSchemaError(
  error: { code?: string; message?: string } | null,
): boolean {
  if (!error) return false;
  return (
    isMissingRelationOrFunctionError(error) ||
    error.code === "42703" ||
    error.code === "PGRST204"
  );
}

/**
 * Lightweight boolean check used ONLY inside server layouts to decide whether
 * an already-verified super admin gets a discreet Control Plane shortcut link.
 */
export const isCurrentUserPlatformSuperAdmin = cache(
  async (): Promise<boolean> => {
    try {
      await connection();
      if (!isSupabaseConfigured()) return false;
      const supabase = await createSupabaseServerClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) return false;

      const [{ data: adminRow, error: adminErr }, { data: profileRow }] =
        await Promise.all([
          supabase
            .from("platform_admins")
            .select("user_id, role, status")
            .eq("user_id", user.id)
            .maybeSingle(),
          supabase
            .from("profiles")
            .select("account_status")
            .eq("id", user.id)
            .maybeSingle(),
        ]);

      if (adminErr) return false;
      return evaluatePlatformSuperAdminAccess({
        authenticatedUserId: user.id,
        platformAdminRecord: adminRow
          ? {
              userId: adminRow.user_id,
              role: adminRow.role,
              status: adminRow.status,
            }
          : null,
        profileAccountStatus:
          (profileRow as { account_status?: string } | null)?.account_status ??
          "active",
      }).allowed;
    } catch {
      return false;
    }
  },
);

export type PlatformAdminContextResult =
  | {
      authorized: true;
      schemaPending: false;
      identity: PlatformAdminSessionIdentity;
    }
  | {
      authorized: false;
      schemaPending: boolean;
      reason: string;
      userEmail: string;
    };

/**
 * Strict server-side Super Admin page gate.
 * Unauthenticated callers redirect to /login. Authenticated non-super-admins (including workspace owners)
 * receive authorized: false so Server Components never query or render platform data.
 */
export const requirePlatformSuperAdminPageContext = cache(
  async (): Promise<PlatformAdminContextResult> => {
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
      redirect("/login?next=/super-admin");
    }

    const [{ data: adminRow, error: adminErr }, { data: profileRow }] =
      await Promise.all([
        supabase
          .from("platform_admins")
          .select("user_id, role, status")
          .eq("user_id", user.id)
          .maybeSingle(),
        supabase
          .from("profiles")
          .select("full_name, account_status")
          .eq("id", user.id)
          .maybeSingle(),
      ]);

    if (adminErr && isMissingPlatformSchemaError(adminErr)) {
      return {
        authorized: false,
        schemaPending: true,
        reason:
          "Platform Super Admin tables await migration 20261128000016_platform_super_admin.sql.",
        userEmail: user.email ?? "",
      };
    }

    const check = evaluatePlatformSuperAdminAccess({
      authenticatedUserId: user.id,
      platformAdminRecord: adminRow
        ? {
            userId: adminRow.user_id,
            role: adminRow.role,
            status: adminRow.status,
          }
        : null,
      profileAccountStatus:
        (profileRow as { account_status?: string } | null)?.account_status ??
        "active",
    });

    if (!check.allowed) {
      return {
        authorized: false,
        schemaPending: false,
        reason:
          check.reason ??
          "Platform Super Admin access is restricted to verified SaaS platform operators.",
        userEmail: user.email ?? "",
      };
    }

    return {
      authorized: true,
      schemaPending: false,
      identity: {
        userId: user.id,
        email: user.email ?? "",
        fullName:
          (profileRow as { full_name?: string } | null)?.full_name?.trim() ||
          user.email?.split("@")[0] ||
          "Super Admin",
        role: "super_admin",
      },
    };
  },
);

/**
 * Authoritative guard for Super Admin Server Actions & Route Handlers.
 * Never returns tenant workspace privileges as platform authorization.
 */
export async function requirePlatformSuperAdminMutation(mode: "action" | "api" = "action"): Promise<
  | {
      ok: true;
      supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>;
      userId: string;
      email: string;
    }
  | {
      ok: false;
      status: 401 | 403 | 503;
      error: string;
    }
> {
  if (!isSupabaseConfigured()) {
    return { ok: false, status: 503, error: "Supabase configuration is missing." };
  }

  const supabase =
    mode === "action"
      ? await createSupabaseActionClient()
      : await createSupabaseServerClient();

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return { ok: false, status: 401, error: "Authentication required." };
  }

  const [{ data: adminRow, error: adminErr }, { data: profileRow }] =
    await Promise.all([
      supabase
        .from("platform_admins")
        .select("user_id, role, status")
        .eq("user_id", user.id)
        .maybeSingle(),
      supabase
        .from("profiles")
        .select("account_status")
        .eq("id", user.id)
        .maybeSingle(),
    ]);

  if (adminErr && isMissingPlatformSchemaError(adminErr)) {
    return {
      ok: false,
      status: 503,
      error:
        "Platform Super Admin migration 20261128000016 has not been applied.",
    };
  }

  if (adminErr) {
    return { ok: false, status: 403, error: "Platform authorization check failed." };
  }

  const check = evaluatePlatformSuperAdminAccess({
    authenticatedUserId: user.id,
    platformAdminRecord: adminRow
      ? {
          userId: adminRow.user_id,
          role: adminRow.role,
          status: adminRow.status,
        }
      : null,
    profileAccountStatus:
      (profileRow as { account_status?: string } | null)?.account_status ??
      "active",
  });

  if (!check.allowed) {
    return {
      ok: false,
      status: 403,
      error: check.reason ?? "Platform Super Admin privileges required.",
    };
  }

  return {
    ok: true,
    supabase,
    userId: user.id,
    email: user.email ?? "",
  };
}

