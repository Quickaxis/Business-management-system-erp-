import { NextResponse, type NextRequest } from "next/server";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getNotificationsSummaryForUser } from "@/lib/data/business-queries";
import { resolveAuthorizedNotificationScopes } from "@/lib/notifications/notification-utils";

export async function GET(request: NextRequest) {
  const { user, workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const headers = {
    "Cache-Control": "private, no-store, max-age=0",
  };

  const sp = request.nextUrl.searchParams;
  const syncDue = sp.get("sync") === "1";
  const limitRaw = Number(sp.get("limit") ?? "8");
  const limit = Number.isFinite(limitRaw)
    ? Math.max(1, Math.min(30, Math.trunc(limitRaw)))
    : 8;

  const wsParam = sp.get("workspaceIds")?.trim() ?? "";
  const requestedIds = wsParam
    ? wsParam
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : null;

  const authorizedIds = workspaces
    .filter((w) => w.kind !== "consolidated")
    .map((w) => w.id);

  const scopeCheck = resolveAuthorizedNotificationScopes(
    authorizedIds,
    requestedIds,
  );
  if (!scopeCheck.ok) {
    return NextResponse.json(
      { error: scopeCheck.errorMessage ?? "Unauthorized workspace scope." },
      { status: 403, headers },
    );
  }

  const targetIds =
    requestedIds && requestedIds.length > 0
      ? scopeCheck.targetWorkspaceIds
      : scopedWorkspaceIds;

  const summary = await getNotificationsSummaryForUser({
    scopedWorkspaceIds: targetIds,
    workspaces,
    userId: user.id,
    limit,
    syncDue,
  });

  if (summary.errorMessage && !summary.schemaPending) {
    return NextResponse.json(
      { error: summary.errorMessage },
      { status: 500, headers },
    );
  }

  return NextResponse.json(
    {
      unreadCount: summary.unreadCount,
      pendingReminderCount: summary.pendingReminderCount,
      notifications: summary.notifications,
      schemaPending: summary.schemaPending,
    },
    { headers },
  );
}

