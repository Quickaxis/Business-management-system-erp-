import { NextResponse, type NextRequest } from "next/server";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { queryPaginatedReportsTransactions } from "@/lib/data/business-queries";
import { validateReportFilterParams } from "@/lib/reports/report-utils";

export async function GET(request: NextRequest) {
  const { workspaces, activeWorkspace, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const headers = {
    "Cache-Control": "private, no-store, max-age=0",
  };

  const sp = request.nextUrl.searchParams;
  const validated = validateReportFilterParams({
    scopedWorkspaceIds,
    isConsolidated: activeWorkspace.kind === "consolidated",
    period: sp.get("period"),
    from: sp.get("from"),
    to: sp.get("to"),
    ws: sp.get("ws"),
    direction: sp.get("direction"),
    category: sp.get("category"),
    personId: sp.get("personId"),
    projectId: sp.get("projectId"),
    method: sp.get("method"),
    q: sp.get("q"),
    sortBy: sp.get("sortBy"),
    sortDir: sp.get("sortDir"),
    page: Number(sp.get("page") ?? "1") || 1,
    pageSize: Number(sp.get("pageSize") ?? "25") || 25,
  });

  if (!validated.ok) {
    return NextResponse.json(
      { error: validated.errorMessage ?? "Invalid report filter parameters." },
      { status: 403, headers },
    );
  }

  const wsMap = new Map(
    workspaces
      .filter((w) => w.kind !== "consolidated")
      .map((w) => [w.id, w]),
  );

  const result = await queryPaginatedReportsTransactions({
    targetWorkspaceIds: validated.targetWorkspaceIds,
    wsMap,
    preset: validated.preset,
    customFrom: validated.customFrom,
    customTo: validated.customTo,
    page: validated.page,
    pageSize: validated.pageSize,
    search: validated.search,
    direction: validated.direction,
    personId: validated.personId,
    projectId: validated.projectId,
    category: validated.category,
    paymentMethod: validated.paymentMethod,
    sortBy: validated.sortBy,
    sortDir: validated.sortDir,
  });

  if (result.schemaPending || result.errorMessage) {
    return NextResponse.json(
      { error: result.errorMessage ?? "Unable to load report transactions." },
      { status: 503, headers },
    );
  }

  return NextResponse.json(result.data, { headers });
}
