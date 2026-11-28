import { type NextRequest } from "next/server";
import { executeServiceCronRpc } from "@/lib/auth/cron-auth";

async function handleCronRequest(request: NextRequest) {
  return executeServiceCronRpc(request, {
    rpcName: "run_scheduled_recurring_cron",
    rpcArgs: { p_limit: 100 },
    label: "Recurring",
  });
}

export async function GET(request: NextRequest) {
  return handleCronRequest(request);
}

export async function POST(request: NextRequest) {
  return handleCronRequest(request);
}
