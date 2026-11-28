import { NextResponse, type NextRequest } from "next/server";
import { requirePlatformSuperAdminMutation } from "@/lib/auth/super-admin";
import { getPlatformSystemHealthSnapshot } from "@/lib/data/super-admin-queries";

export async function GET(request: NextRequest) {
  const auth = await requirePlatformSuperAdminMutation("api");
  const headers = {
    "Cache-Control": "private, no-store, max-age=0",
  };

  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error },
      { status: auth.status, headers },
    );
  }

  const forceRefresh = request.nextUrl.searchParams.get("refresh") === "1";
  const snapshot = await getPlatformSystemHealthSnapshot({
    forceR2Refresh: forceRefresh,
  });
  if (snapshot.schemaPending) {
    return NextResponse.json(
      {
        error: "Platform Super Admin migration 016 pending.",
        schemaPending: true,
        health: snapshot.health,
      },
      { status: 503, headers },
    );
  }

  return NextResponse.json(
    {
      ok: snapshot.health.dbConnected,
      health: snapshot.health,
      errorMessage: snapshot.errorMessage ?? null,
    },
    { status: 200, headers },
  );
}

