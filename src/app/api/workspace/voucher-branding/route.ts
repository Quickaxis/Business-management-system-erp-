import { NextResponse } from "next/server";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getWorkspaceVoucherBrandingMap } from "@/lib/data/business-queries";

export async function GET(request: Request) {
  const { workspaces } = await requireAuthenticatedAppContext();
  const realWorkspaceIds = workspaces
    .filter((w) => w.kind !== "consolidated")
    .map((w) => w.id);

  const brandingByWorkspace =
    await getWorkspaceVoucherBrandingMap(realWorkspaceIds);

  const url = new URL(request.url);
  const requestedWsId = url.searchParams.get("workspaceId");
  const branding =
    requestedWsId && realWorkspaceIds.includes(requestedWsId)
      ? (brandingByWorkspace[requestedWsId] ?? null)
      : undefined;

  return NextResponse.json(
    { brandingByWorkspace, ...(branding !== undefined ? { branding } : {}) },
    { headers: { "Cache-Control": "private, no-store, max-age=0" } },
  );
}

