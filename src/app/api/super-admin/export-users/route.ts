import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requirePlatformSuperAdminMutation } from "@/lib/auth/super-admin";
import { queryPlatformUsersPage } from "@/lib/data/super-admin-queries";
import { sanitizePlatformSearchTerm } from "@/lib/super-admin/super-admin-utils";

const uuidSchema = z.string().uuid();

function csvSafeCell(raw: string | number | null | undefined): string {
  const str = String(raw ?? "");
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

export async function GET(request: NextRequest) {
  const auth = await requirePlatformSuperAdminMutation("api");
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error },
      { status: auth.status, headers: { "Cache-Control": "private, no-store, max-age=0" } },
    );
  }

  const sp = request.nextUrl.searchParams;
  const search = sanitizePlatformSearchTerm(sp.get("search"));
  const statusParam = sp.get("status");
  const platformAccessParam = sp.get("platformAccess");
  const workspaceIdParam = sp.get("workspaceId");
  const roleParam = sp.get("role");
  const sortByParam = sp.get("sortBy");
  const sortDirParam = sp.get("sortDir");

  const validWorkspaceId =
    workspaceIdParam && uuidSchema.safeParse(workspaceIdParam).success
      ? workspaceIdParam
      : null;

  const headersRow = [
    "User ID",
    "Full Name",
    "Email",
    "Account Status",
    "Platform Access",
    "Workspace Memberships",
    "Registration Date",
    "Last Login",
  ].join(",");

  const lines: string[] = [headersRow];
  let page = 1;
  const pageSize = 100;

  while (page <= 100) {
    const res = await queryPlatformUsersPage({
      page,
      pageSize,
      search,
      accountStatus:
        statusParam === "active" || statusParam === "suspended" ? statusParam : "all",
      platformAccess:
        platformAccessParam === "super_admin" || platformAccessParam === "standard"
          ? platformAccessParam
          : "all",
      workspaceId: validWorkspaceId,
      workspaceRole:
        roleParam === "owner" ||
        roleParam === "admin" ||
        roleParam === "member" ||
        roleParam === "viewer"
          ? roleParam
          : "all",
      sortBy:
        sortByParam === "name" || sortByParam === "full_name"
          ? "full_name"
          : sortByParam === "last_sign_in_at"
            ? "last_sign_in_at"
            : "created_at",
      sortDir: sortDirParam === "asc" || sortDirParam === "desc" ? sortDirParam : "desc",
    });

    if (res.errorMessage) {
      return NextResponse.json(
        { error: "Unable to export platform users." },
        { status: 500, headers: { "Cache-Control": "private, no-store, max-age=0" } },
      );
    }

    for (const user of res.pageData.items) {
      const membershipsSummary =
        user.memberships.length > 0
          ? user.memberships
              .map((m) => `${m.workspaceName} (${m.role} / ${m.memberStatus})`)
              .join("; ")
          : "None";

      lines.push(
        [
          csvSafeCell(user.userId),
          csvSafeCell(user.fullName || "Unnamed User"),
          csvSafeCell(user.email),
          csvSafeCell(user.accountStatus),
          csvSafeCell(user.isPlatformAdmin ? "Super Admin" : "Standard User"),
          csvSafeCell(membershipsSummary),
          csvSafeCell(user.createdAt),
          csvSafeCell(user.lastSignInAt ?? ""),
        ].join(","),
      );
    }

    if (!res.pageData.hasMore || res.pageData.items.length === 0) {
      break;
    }
    page += 1;
  }

  return new NextResponse(lines.join("\r\n"), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="platform-users-export.csv"',
      "Cache-Control": "private, no-store, max-age=0",
    },
  });
}
