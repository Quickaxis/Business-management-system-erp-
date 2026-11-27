import { NextResponse, type NextRequest } from "next/server";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { queryPaginatedReportsTransactions } from "@/lib/data/business-queries";
import type { DateRangePreset } from "@/types/workspace";

const VALID_PRESETS = new Set<DateRangePreset>([
  "today",
  "week",
  "month",
  "last_month",
  "year",
  "custom",
]);

export async function GET(request: NextRequest) {
  const { workspaces, activeWorkspace, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const sp = request.nextUrl.searchParams;
  const presetParam = sp.get("period") ?? "month";
  const preset: DateRangePreset = VALID_PRESETS.has(presetParam as DateRangePreset)
    ? (presetParam as DateRangePreset)
    : "month";

  const customFrom = sp.get("from") ?? undefined;
  const customTo = sp.get("to") ?? undefined;
  const wsParam = sp.get("ws")?.trim() ?? "all";

  // Strictly enforce authenticated workspace isolation (All Companies excludes Personal)
  const targetWorkspaceIds =
    activeWorkspace.kind === "consolidated" &&
    wsParam !== "all" &&
    scopedWorkspaceIds.includes(wsParam)
      ? [wsParam]
      : scopedWorkspaceIds;

  const page = Number(sp.get("page") ?? "1") || 1;
  const pageSize = Number(sp.get("pageSize") ?? "25") || 25;
  const search = sp.get("q") ?? "";
  const personId = sp.get("personId") ?? "all";
  const category = sp.get("category") ?? "all";
  const paymentMethod = sp.get("method") ?? "all";

  const wsMap = new Map(
    workspaces
      .filter((w) => w.kind !== "consolidated")
      .map((w) => [w.id, w]),
  );

  const result = await queryPaginatedReportsTransactions({
    targetWorkspaceIds,
    wsMap,
    preset,
    customFrom,
    customTo,
    page,
    pageSize,
    search,
    personId,
    category,
    paymentMethod,
  });

  if (result.schemaPending || result.errorMessage) {
    return NextResponse.json(
      { error: result.errorMessage ?? "Unable to load report transactions." },
      { status: 503 },
    );
  }

  return NextResponse.json(result.data);
}

