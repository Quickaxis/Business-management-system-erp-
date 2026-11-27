/**
 * Server-only Administrative User Confirmation Script
 *
 * Usage:
 *   Set SUPABASE_SERVICE_ROLE_KEY and NEXT_PUBLIC_SUPABASE_URL in your server/shell environment
 *   (NEVER in NEXT_PUBLIC_* variables, client code, or logs), then run:
 *
 *   node scripts/admin-confirm-user.mjs --email user@example.com
 */

import { createClient } from "@supabase/supabase-js";
import { z } from "zod";

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--") && i + 1 < argv.length) {
      args[token.slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

const inputSchema = z.object({
  email: z.string().trim().email("A valid email address is required."),
});

async function main() {
  const supabaseUrl =
    process.env.SUPABASE_URL?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!supabaseUrl || !serviceRoleKey) {
    console.error(
      "Missing required server environment variables: NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY.",
    );
    process.exit(1);
  }

  const rawArgs = parseArgs(process.argv.slice(2));
  const parsed = inputSchema.safeParse({ email: rawArgs.email });

  if (!parsed.success) {
    console.error("Invalid arguments:", parsed.error.issues[0]?.message);
    process.exit(1);
  }

  const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  // Locate the existing user without modifying any other accounts
  let targetUser = null;
  let page = 1;
  while (!targetUser) {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({
      page,
      perPage: 100,
    });
    if (error) {
      console.error("Failed to list users:", error.message);
      process.exit(1);
    }
    targetUser =
      data.users.find(
        (u) => u.email?.toLowerCase() === parsed.data.email.toLowerCase(),
      ) ?? null;
    if (targetUser || data.users.length < 100) break;
    page += 1;
  }

  if (!targetUser) {
    console.error("Authorized user not found for email:", parsed.data.email);
    process.exit(1);
  }

  if (targetUser.email_confirmed_at) {
    console.log(
      `User already confirmed: id=${targetUser.id} email=${targetUser.email} confirmed_at=${targetUser.email_confirmed_at}`,
    );
    return;
  }

  const { data: updated, error: updateError } =
    await supabaseAdmin.auth.admin.updateUserById(targetUser.id, {
      email_confirm: true,
    });

  if (updateError) {
    console.error("Failed to confirm user:", updateError.message);
    process.exit(1);
  }

  console.log(
    `Confirmed user via Supabase Admin API: id=${updated.user.id} email=${updated.user.email} confirmed_at=${updated.user.email_confirmed_at}`,
  );
}

main().catch((err) => {
  console.error("Unexpected error:", err instanceof Error ? err.message : err);
  process.exit(1);
});

