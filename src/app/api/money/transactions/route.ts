import { NextResponse, type NextRequest } from "next/server";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { queryPaginatedMoneyTransactions } from "@/lib/data/business-queries";

export async function GET(request: NextRequest) {
  const { workspaces, activeWorkspace, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const sp = request.nextUrl.searchParams;
  const wsParam = sp.get("ws")?.trim() ?? "all";
  const directionParam = sp.get("direction") ?? "all";
  const direction =
    directionParam === "in" || directionParam === "out"
      ? directionParam
      : "all";

  const targetWorkspaceIds =
    activeWorkspace.kind === "consolidated" &&
    wsParam !== "all" &&
    scopedWorkspaceIds.includes(wsParam)
      ? [wsParam]
      : scopedWorkspaceIds;

  const page = Number(sp.get("page") ?? "1") || 1;
  const pageSize = Number(sp.get("pageSize") ?? "25") || 25;
  const search = sp.get("q") ?? "";
  const paymentMethod = sp.get("method") ?? "all";
  const status = sp.get("status") ?? "all";

  const wsMap = new Map(
    workspaces
      .filter((w) => w.kind !== "consolidated")
      .map((w) => [w.id, w]),
  );

  const result = await queryPaginatedMoneyTransactions({
    targetWorkspaceIds,
    wsMap,
    direction,
    page,
    pageSize,
    search,
    paymentMethod,
    status,
  });

  if (result.schemaPending || result.errorMessage) {
    return NextResponse.json(
      { error: result.errorMessage ?? "Unable to load transactions." },
      { status: 503 },
    );
  }

  return NextResponse.json(result.data);
}

