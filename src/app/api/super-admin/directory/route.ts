import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requirePlatformSuperAdminMutation } from "@/lib/auth/super-admin";
import {
  queryPlatformAuditLogsPage,
  queryPlatformUsersPage,
  queryPlatformWorkspaceMembersPage,
  queryPlatformWorkspacesPage,
} from "@/lib/data/super-admin-queries";
import {
  normalizePlatformPagination,
  sanitizePlatformSearchTerm,
} from "@/lib/super-admin/super-admin-utils";

const HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
};

const uuidSchema = z.string().uuid();

export async function GET(request: NextRequest) {
  const auth = await requirePlatformSuperAdminMutation("api");
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error },
      { status: auth.status, headers: HEADERS },
    );
  }

  const sp = request.nextUrl.searchParams;
  const kind = sp.get("kind") ?? "workspaces";
  const { page, pageSize } = normalizePlatformPagination({
    page: sp.get("page"),
    pageSize: sp.get("pageSize"),
  });
  const search = sanitizePlatformSearchTerm(sp.get("search"));

  if (kind === "workspaces") {
    const statusParam = sp.get("status");
    const typeParam = sp.get("type");
    const res = await queryPlatformWorkspacesPage({
      page,
      pageSize,
      search,
      status:
        statusParam === "active" || statusParam === "suspended"
          ? statusParam
          : "all",
      type:
        typeParam === "company" || typeParam === "personal" ? typeParam : "all",
    });
    if (res.errorMessage) {
      return NextResponse.json(
        { error: "Unable to load platform workspaces." },
        { status: 500, headers: HEADERS },
      );
    }
    return NextResponse.json(res.pageData, { status: 200, headers: HEADERS });
  }

  if (kind === "users") {
    const filterParam = sp.get("filter");
    const accountStatusParam = sp.get("accountStatus");
    const platformAccessParam = sp.get("platformAccess");
    const workspaceIdParam = sp.get("workspaceId");
    const workspaceRoleParam = sp.get("workspaceRole");
    const sortByParam = sp.get("sortBy");
    const sortDirParam = sp.get("sortDir");
    const safeWorkspaceId =
      workspaceIdParam && uuidSchema.safeParse(workspaceIdParam).success
        ? workspaceIdParam
        : null;

    const res = await queryPlatformUsersPage({
      page,
      pageSize,
      search,
      filter:
        filterParam === "active" ||
        filterParam === "suspended" ||
        filterParam === "admins"
          ? filterParam
          : "all",
      accountStatus:
        accountStatusParam === "active" ||
        accountStatusParam === "suspended" ||
        accountStatusParam === "missing_profile"
          ? accountStatusParam
          : undefined,
      platformAccess:
        platformAccessParam === "super_admin" ||
        platformAccessParam === "standard"
          ? platformAccessParam
          : undefined,
      workspaceId: safeWorkspaceId,
      workspaceRole:
        workspaceRoleParam === "owner" ||
        workspaceRoleParam === "admin" ||
        workspaceRoleParam === "member" ||
        workspaceRoleParam === "viewer"
          ? workspaceRoleParam
          : "all",
      sortBy:
        sortByParam === "full_name" ||
        sortByParam === "last_sign_in_at" ||
        sortByParam === "created_at"
          ? sortByParam
          : "created_at",
      sortDir: sortDirParam === "asc" ? "asc" : "desc",
    });
    if (res.errorMessage) {
      return NextResponse.json(
        { error: "Unable to load platform users." },
        { status: 500, headers: HEADERS },
      );
    }
    return NextResponse.json(res.pageData, { status: 200, headers: HEADERS });
  }

  if (kind === "audit") {
    const targetParam = sp.get("targetType");
    const actionParam = sanitizePlatformSearchTerm(sp.get("action"));
    const actorSearchParam = sanitizePlatformSearchTerm(sp.get("actorSearch"));
    const wsIdParam = sp.get("workspaceId");
    const safeWorkspaceId =
      wsIdParam && uuidSchema.safeParse(wsIdParam).success ? wsIdParam : null;
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    const fromDateParam = sp.get("fromDate");
    const toDateParam = sp.get("toDate");

    const res = await queryPlatformAuditLogsPage({
      page,
      pageSize,
      search,
      targetType:
        targetParam === "workspace" ||
        targetParam === "user" ||
        targetParam === "platform_admin" ||
        targetParam === "system"
          ? targetParam
          : "all",
      action: actionParam,
      actorSearch: actorSearchParam,
      workspaceId: safeWorkspaceId,
      fromDate:
        fromDateParam && dateRe.test(fromDateParam) ? fromDateParam : null,
      toDate: toDateParam && dateRe.test(toDateParam) ? toDateParam : null,
    });
    if (res.errorMessage) {
      return NextResponse.json(
        { error: "Unable to load platform audit logs." },
        { status: 500, headers: HEADERS },
      );
    }
    return NextResponse.json(res.pageData, { status: 200, headers: HEADERS });
  }

  if (kind === "members") {
    const wsId = sp.get("workspaceId") ?? "";
    if (!uuidSchema.safeParse(wsId).success) {
      return NextResponse.json(
        { error: "Invalid workspace identifier." },
        { status: 400, headers: HEADERS },
      );
    }
    const roleParam = sp.get("role");
    const statusParam = sp.get("status");
    const res = await queryPlatformWorkspaceMembersPage({
      workspaceId: wsId,
      page,
      pageSize,
      search,
      role:
        roleParam === "owner" ||
        roleParam === "admin" ||
        roleParam === "member" ||
        roleParam === "viewer"
          ? roleParam
          : "all",
      status:
        statusParam === "active" ||
        statusParam === "invited" ||
        statusParam === "suspended"
          ? statusParam
          : "all",
    });
    if (res.errorMessage) {
      return NextResponse.json(
        { error: "Unable to load workspace members." },
        { status: 500, headers: HEADERS },
      );
    }
    return NextResponse.json(res.pageData, { status: 200, headers: HEADERS });
  }

  return NextResponse.json(
    { error: "Unsupported directory query type." },
    { status: 400, headers: HEADERS },
  );
}
