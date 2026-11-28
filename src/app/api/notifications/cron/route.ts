import { type NextRequest } from "next/server";
import { executeServiceCronRpc } from "@/lib/auth/cron-auth";

async function handleCronRequest(request: NextRequest) {
  return executeServiceCronRpc(request, {
    rpcName: "run_scheduled_notifications_cron",
    rpcArgs: {},
    label: "Notifications",
  });
}

export async function GET(request: NextRequest) {
  return handleCronRequest(request);
}

export async function POST(request: NextRequest) {
  return handleCronRequest(request);
}

