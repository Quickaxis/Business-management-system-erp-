import { NextResponse, type NextRequest } from "next/server";
import type {
  AuditActionKind,
  AuditModuleKey,
} from "@/lib/audit/audit-log-utils";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { queryPaginatedAuditLogs } from "@/lib/data/business-queries";

const VALID_MODULES = new Set<AuditModuleKey>([
  "finance",
  "people",
  "upi",
  "projects",
  "workspace",
  "documents",
  "leads",
  "tasks",
  "reminders",
  "other",
]);

const VALID_ACTIONS = new Set<AuditActionKind>([
  "create",
  "update",
  "delete",
  "restore",
]);

export async function GET(request: NextRequest) {
  const { user, workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const headers = {
    "Cache-Control": "private, no-store, max-age=0",
  };

  const sp = request.nextUrl.searchParams;
  const wsParam = sp.get("ws")?.trim() || "all";
  const rawModule = sp.get("module")?.trim() || "all";
  const rawAction = sp.get("action")?.trim() || "all";
  const actorUserId = sp.get("actor")?.trim() || "all";
  const fromDate = sp.get("from")?.trim() || "";
  const toDate = sp.get("to")?.trim() || "";
  const search = sp.get("q") ?? "";
  const page = Number(sp.get("page") ?? "1") || 1;
  const pageSize = Number(sp.get("pageSize") ?? "25") || 25;

  const moduleFilter: AuditModuleKey | "all" = VALID_MODULES.has(
    rawModule as AuditModuleKey,
  )
    ? (rawModule as AuditModuleKey)
    : "all";

  const actionKind: AuditActionKind | "all" = VALID_ACTIONS.has(
    rawAction as AuditActionKind,
  )
    ? (rawAction as AuditActionKind)
    : "all";

  const result = await queryPaginatedAuditLogs({
    scopedWorkspaceIds,
    workspaces,
    currentUserId: user.id,
    currentUserName: user.fullName,
    selectedWorkspaceId: wsParam,
    moduleFilter,
    actionKind,
    actorUserId,
    fromDate,
    toDate,
    search,
    page,
    pageSize,
  });

  if (result.schemaPending || result.errorMessage) {
    const status =
      result.errorMessage?.includes("not authorized") ||
      result.errorMessage?.includes("outside your authorized") ||
      result.errorMessage?.includes("permissions")
        ? 403
        : 503;
    return NextResponse.json(
      { error: result.errorMessage ?? "Unable to load audit logs." },
      { status, headers },
    );
  }

  return NextResponse.json(result.data, { headers });
}

