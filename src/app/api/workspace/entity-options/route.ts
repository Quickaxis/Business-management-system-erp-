import { NextResponse, type NextRequest } from "next/server";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getWorkspaceEntityOptions } from "@/lib/data/business-queries";

export async function GET(request: NextRequest) {
  const { workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const sp = request.nextUrl.searchParams;
  const includeTransactions = sp.get("includeTransactions") === "1";
  const wsParam = sp.get("workspaceIds") ?? "";

  const authorizedIds = new Set(
    workspaces.filter((w) => w.kind !== "consolidated").map((w) => w.id),
  );
  const requestedIds = wsParam
    .split(",")
    .map((s) => s.trim())
    .filter((id) => authorizedIds.has(id));

  const targetWorkspaceIds =
    requestedIds.length > 0 ? requestedIds : scopedWorkspaceIds;

  const options = await getWorkspaceEntityOptions(targetWorkspaceIds, {
    includeTransactions,
  });

  return NextResponse.json(options);
}

