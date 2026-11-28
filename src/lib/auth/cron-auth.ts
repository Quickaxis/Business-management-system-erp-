import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  executeCronJobWithClient,
  type CronCatchUpOptions,
  verifyCronBearerSecret,
} from "./cron-runner";

export { verifyCronBearerSecret };

/**
 * Shared fail-closed Next.js route handler for unattended CRON_SECRET + service_role RPCs.
 */
export async function executeServiceCronRpc(
  request: NextRequest,
  options: {
    rpcName: string;
    rpcArgs?: Record<string, unknown>;
    label: string;
    catchUp?: CronCatchUpOptions;
  },
) {
  const outcome = await executeCronJobWithClient(
    request.headers.get("authorization"),
    {
      ...options,
      createAdminClient: (url, serviceRoleKey) =>
        createClient(url, serviceRoleKey, {
          auth: {
            persistSession: false,
            autoRefreshToken: false,
          },
        }),
    },
  );

  return NextResponse.json(outcome.body, {
    status: outcome.status,
    headers: outcome.headers,
  });
}
