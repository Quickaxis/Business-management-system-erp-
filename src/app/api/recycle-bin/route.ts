import { NextResponse, type NextRequest } from "next/server";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { queryPaginatedRecycleBinItems } from "@/lib/data/business-queries";

export async function GET(request: NextRequest) {
  const { user, workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const headers = {
    "Cache-Control": "private, no-store, max-age=0",
  };

  const sp = request.nextUrl.searchParams;
  const wsParam = sp.get("ws")?.trim() || "all";
  const moduleParam = sp.get("module")?.trim() || "all";
  const sortParam = sp.get("sort")?.trim() || "newest";
  const search = sp.get("q") ?? "";
  const page = Number(sp.get("page") ?? "1") || 1;
  const pageSize = Number(sp.get("pageSize") ?? "25") || 25;

  const result = await queryPaginatedRecycleBinItems({
    scopedWorkspaceIds,
    workspaces,
    currentUserId: user.id,
    currentUserName: user.fullName,
    selectedWorkspaceId: wsParam,
    moduleFilter: moduleParam,
    sortOrder: sortParam,
    search,
    page,
    pageSize,
  });

  if (result.schemaPending || result.errorMessage) {
    const status =
      result.errorMessage?.includes("outside your authorized") ||
      result.errorMessage?.includes("not authorized")
        ? 403
        : 503;
    return NextResponse.json(
      {
        error: result.errorMessage ?? "Unable to load Recycle Bin items.",
        schemaPending: result.schemaPending,
      },
      { status, headers },
    );
  }

  return NextResponse.json(result.data, { headers });
}

