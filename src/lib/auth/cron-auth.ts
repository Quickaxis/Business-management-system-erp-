import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getSupabasePublicConfig } from "@/lib/supabase/config";

export function verifyCronBearerSecret(
  authHeader: string | null,
  expectedSecret: string,
): boolean {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return false;
  const provided = Buffer.from(authHeader.slice(7).trim(), "utf8");
  const expected = Buffer.from(expectedSecret.trim(), "utf8");
  if (provided.length === 0 || provided.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(provided, expected);
}

/**
 * Shared fail-closed handler for unattended CRON_SECRET + service_role RPC routes.
 */
export async function executeServiceCronRpc(
  request: NextRequest,
  options: {
    rpcName: string;
    rpcArgs?: Record<string, unknown>;
    label: string;
  },
) {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!cronSecret) {
    return NextResponse.json(
      { error: `${options.label} scheduler secret (CRON_SECRET) is not configured.` },
      { status: 503 },
    );
  }

  if (!verifyCronBearerSecret(request.headers.get("authorization"), cronSecret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const publicCfg = getSupabasePublicConfig();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!publicCfg || !serviceRoleKey) {
    return NextResponse.json(
      {
        error:
          "Server scheduler credentials are incomplete (requires NEXT_PUBLIC_SUPABASE_URL and server-only SUPABASE_SERVICE_ROLE_KEY, or run pg_cron in Supabase directly).",
      },
      { status: 503 },
    );
  }

  const adminClient = createClient(publicCfg.url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  const { data, error } = await adminClient.rpc(
    options.rpcName,
    options.rpcArgs ?? {},
  );

  if (error) {
    return NextResponse.json(
      { error: error.message || `Failed to execute ${options.label} cron batch.` },
      { status: 500 },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      result: data ?? {},
    },
    {
      headers: {
        "Cache-Control": "no-store, max-age=0",
      },
    },
  );
}

