/**
 * Server-only Administrative User Provisioning Script
 *
 * Usage:
 *   Set SUPABASE_SERVICE_ROLE_KEY and NEXT_PUBLIC_SUPABASE_URL in your server/shell environment
 *   (NEVER in NEXT_PUBLIC_* variables or client code), then run:
 *
 *   # Option A: Send an invite email (user sets their own password)
 *   node scripts/admin-create-user.mjs --email user@company.com --name "Full Name" --invite
 *
 *   # Option B: Create an authorized user with an initial password (reads password from env)
 *   ADMIN_USER_PASSWORD="StrongPassword123!" node scripts/admin-create-user.mjs --email user@company.com --name "Full Name"
 */

import { createClient } from "@supabase/supabase-js";
import { z } from "zod";

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--invite") {
      args.invite = true;
    } else if (token.startsWith("--") && i + 1 < argv.length) {
      args[token.slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

const inputSchema = z.object({
  email: z.string().trim().email("Valid email is required."),
  fullName: z.string().trim().min(2, "Full name must be at least 2 chars.").max(80),
  invite: z.boolean().optional(),
  password: z.string().min(8, "Password must be at least 8 chars.").max(128).optional(),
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
  const passwordFromEnv = process.env.ADMIN_USER_PASSWORD?.trim();

  const parsed = inputSchema.safeParse({
    email: rawArgs.email,
    fullName: rawArgs.name,
    invite: Boolean(rawArgs.invite),
    password: rawArgs.invite ? undefined : passwordFromEnv,
  });

  if (!parsed.success) {
    console.error("Invalid arguments:", parsed.error.issues[0]?.message);
    process.exit(1);
  }

  if (!parsed.data.invite && !parsed.data.password) {
    console.error(
      "Provide either --invite or set ADMIN_USER_PASSWORD in the shell environment.",
    );
    process.exit(1);
  }

  const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  if (parsed.data.invite) {
    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL?.trim();
    const redirectTo = siteUrl
      ? `${new URL(siteUrl).origin}/auth/callback?next=/reset-password`
      : undefined;

    const { data, error } = await supabaseAdmin.auth.admin.inviteUserByEmail(
      parsed.data.email,
      {
        data: { full_name: parsed.data.fullName },
        redirectTo,
      },
    );

    if (error) {
      console.error("Failed to invite user:", error.message);
      process.exit(1);
    }

    console.log(
      `Invited authorized user: id=${data.user.id} email=${data.user.email}`,
    );
    return;
  }

  const { data, error } = await supabaseAdmin.auth.admin.createUser({
    email: parsed.data.email,
    password: parsed.data.password,
    email_confirm: true,
    user_metadata: {
      full_name: parsed.data.fullName,
    },
  });

  if (error) {
    console.error("Failed to create user:", error.message);
    process.exit(1);
  }

  console.log(
    `Created authorized user: id=${data.user.id} email=${data.user.email}`,
  );
}

main().catch((err) => {
  console.error("Unexpected error:", err instanceof Error ? err.message : err);
  process.exit(1);
});

