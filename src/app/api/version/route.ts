import { NextResponse } from "next/server";
import { connection } from "next/server";

export async function GET() {
  await connection();
  const deploymentId =
    process.env.VERCEL_DEPLOYMENT_ID ??
    process.env.NEXT_DEPLOYMENT_ID ??
    "local";

  return NextResponse.json(
    { deploymentId },
    {
      headers: {
        "Cache-Control": "private, no-store, max-age=0",
      },
    },
  );
}

