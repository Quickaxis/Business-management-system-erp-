import { connection } from "next/server";
import Link from "next/link";
import { cookies } from "next/headers";
import { SuperAdminWorkspaceDetail } from "@/components/super-admin/super-admin-workspace-detail";
import { requirePlatformSuperAdminPageContext } from "@/lib/auth/super-admin";
import {
  queryPlatformAuditLogsPage,
  queryPlatformUsersPage,
  queryPlatformWorkspaceDetail,
  queryPlatformWorkspaceMembersPage,
} from "@/lib/data/super-admin-queries";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { SUPPORT_TOKEN_COOKIE_NAME } from "@/lib/super-admin/super-admin-utils";

export default async function SuperAdminWorkspaceDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await connection();
  const { id } = await params;
  const ctx = await requirePlatformSuperAdminPageContext();
  if (!ctx.authorized) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-900">
        {ctx.reason ?? "Platform Super Admin access required."}
      </div>
    );
  }

  const cookieStore = await cookies();
  const hasSupportCookie = Boolean(
    cookieStore.get(SUPPORT_TOKEN_COOKIE_NAME)?.value?.trim(),
  );
  const supabase = await createSupabaseServerClient();

  const [{ workspace, errorMessage }, membersRes, auditRes, usersRes, verifyRes] =
    await Promise.all([
      queryPlatformWorkspaceDetail(id),
      queryPlatformWorkspaceMembersPage({
        workspaceId: id,
        page: 1,
        pageSize: 25,
      }),
      queryPlatformAuditLogsPage({
        workspaceId: id,
        page: 1,
        pageSize: 25,
      }),
      queryPlatformUsersPage({
        page: 1,
        pageSize: 100,
        search: "",
        filter: "all",
      }),
      hasSupportCookie
        ? supabase.rpc("platform_verify_active_support_session", {
            p_workspace_id: id,
          })
        : Promise.resolve({ data: { active: false }, error: null }),
    ]);

  if (!workspace) {
    return (
      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-6">
        <p className="text-sm font-semibold text-slate-900">
          {errorMessage ?? "Workspace could not be loaded."}
        </p>
        <Link
          href="/super-admin?tab=workspaces"
          className="text-xs font-semibold text-violet-700 hover:underline"
        >
          Back to Workspace Directory
        </Link>
      </div>
    );
  }

  const supportActive = Boolean(
    (verifyRes.data as { active?: boolean } | null)?.active,
  );

  return (
    <SuperAdminWorkspaceDetail
      workspace={workspace}
      initialMembersPage={membersRes.pageData}
      initialAuditPage={auditRes.pageData}
      allUsers={usersRes.pageData.items}
      initialSupportSessionActive={supportActive}
    />
  );
}

