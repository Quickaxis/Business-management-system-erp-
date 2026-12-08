import { NextResponse, type NextRequest } from "next/server";
import { verifyCronBearerSecret } from "@/lib/auth/cron-auth";
import {
  createServiceRoleClient,
  drainPaymentScanQueue,
} from "@/lib/money/scan-job-worker";

export const maxDuration = 60;

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store, max-age=0" };

async function handleWorker(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET?.trim() ?? "";
  if (!cronSecret || !process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()) {
    return NextResponse.json(
      { error: "Cron worker credentials are not configured." },
      { status: 503, headers: PRIVATE_NO_STORE },
    );
  }

  const authorized = verifyCronBearerSecret(
    request.headers.get("authorization"),
    cronSecret,
  );
  if (!authorized) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: PRIVATE_NO_STORE },
    );
  }

  const summary = await drainPaymentScanQueue({ limit: 10 });

  const admin = createServiceRoleClient();
  let cleaned = 0;
  if (admin) {
    const { data } = await admin.rpc("cleanup_old_payment_scan_jobs", {
      p_retain_days: 90,
    });
    if (typeof data === "number") cleaned = data;
  }

  return NextResponse.json(
    { ...summary, cleaned },
    { status: summary.ok ? 200 : 500, headers: PRIVATE_NO_STORE },
  );
}

export async function GET(request: NextRequest) {
  return handleWorker(request);
}

export async function POST(request: NextRequest) {
  return handleWorker(request);
}
