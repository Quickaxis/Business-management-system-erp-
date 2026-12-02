import { NextResponse, type NextRequest } from "next/server";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import {
  getMoneyReportingData,
  getMonthlyCashFlowOnly,
} from "@/lib/data/business-queries";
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
  const { workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const sp = request.nextUrl.searchParams;
  const periodParam = sp.get("period")?.trim() ?? "month";
  const preset: DateRangePreset = VALID_PRESETS.has(
    periodParam as DateRangePreset,
  )
    ? (periodParam as DateRangePreset)
    : "month";
  const from = sp.get("from")?.trim() || undefined;
  const to = sp.get("to")?.trim() || undefined;
  const wsParam = sp.get("ws")?.trim() ?? "all";

  const targetWorkspaceIds =
    wsParam !== "all" && scopedWorkspaceIds.includes(wsParam)
      ? [wsParam]
      : scopedWorkspaceIds;

  if (sp.get("seriesOnly") === "1") {
    const months = sp.get("months") === "12" ? 12 : 6;
    const seriesRes = await getMonthlyCashFlowOnly(targetWorkspaceIds, months);
    if (seriesRes.schemaPending || seriesRes.errorMessage) {
      return NextResponse.json(
        { error: seriesRes.errorMessage ?? "Unable to load cash flow series." },
        { status: 503 },
      );
    }
    return NextResponse.json(
      { monthlyCashFlow: seriesRes.data },
      { headers: { "Cache-Control": "private, no-store, max-age=0" } },
    );
  }

  const result = await getMoneyReportingData(
    targetWorkspaceIds,
    workspaces,
    preset,
    from,
    to,
  );

  if (result.schemaPending || result.errorMessage) {
    return NextResponse.json(
      { error: result.errorMessage ?? "Unable to load Money reporting." },
      { status: 503 },
    );
  }

  return NextResponse.json(result.data, {
    headers: { "Cache-Control": "private, no-store, max-age=0" },
  });
}

