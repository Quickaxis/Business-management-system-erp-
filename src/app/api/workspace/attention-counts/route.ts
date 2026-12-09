import { NextResponse } from "next/server";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getSidebarAttentionCounts } from "@/lib/data/business-queries";

export async function GET() {
  const { scopedWorkspaceIds } = await requireAuthenticatedAppContext();
  const counts = await getSidebarAttentionCounts(scopedWorkspaceIds);
  return NextResponse.json(counts, {
    headers: { "Cache-Control": "private, no-store, max-age=0" },
  });
}

