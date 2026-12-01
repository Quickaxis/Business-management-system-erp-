import { connection } from "next/server";
import Link from "next/link";
import { SuperAdminUserDetail } from "@/components/super-admin/super-admin-user-detail";
import { requirePlatformSuperAdminPageContext } from "@/lib/auth/super-admin";
import {
  queryPlatformAuditLogsPage,
  queryPlatformUserDetail,
  queryPlatformWorkspacesPage,
} from "@/lib/data/super-admin-queries";

export default async function SuperAdminUserDetailPage({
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

  const [{ user, errorMessage }, auditRes, workspacesRes] = await Promise.all([
    queryPlatformUserDetail(id),
    queryPlatformAuditLogsPage({
      page: 1,
      pageSize: 15,
      search: id,
    }),
    queryPlatformWorkspacesPage({
      page: 1,
      pageSize: 100,
      search: "",
      status: "all",
      type: "all",
    }),
  ]);

  if (!user) {
    return (
      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-6">
        <p className="text-sm font-semibold text-slate-900">
          {errorMessage ?? "User profile could not be loaded."}
        </p>
        <Link
          href="/super-admin?tab=users"
          className="text-xs font-semibold text-violet-700 hover:underline"
        >
          Back to Users Directory
        </Link>
      </div>
    );
  }

  return (
    <SuperAdminUserDetail
      user={user}
      recentAuditLogs={auditRes.pageData.items}
      allWorkspaces={workspacesRes.pageData.items}
      currentAdminUserId={ctx.identity.userId}
    />
  );
}
