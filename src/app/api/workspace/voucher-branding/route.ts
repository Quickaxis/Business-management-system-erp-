import { NextResponse } from "next/server";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getWorkspaceVoucherBrandingMap } from "@/lib/data/business-queries";

export async function GET() {
  const { workspaces } = await requireAuthenticatedAppContext();
  const realWorkspaceIds = workspaces
    .filter((w) => w.kind !== "consolidated")
    .map((w) => w.id);

  const brandingByWorkspace =
    await getWorkspaceVoucherBrandingMap(realWorkspaceIds);

  return NextResponse.json(
    { brandingByWorkspace },
    { headers: { "Cache-Control": "private, no-store, max-age=0" } },
  );
}

