import "server-only";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { cookies, headers } from "next/headers";
import { requireSupabasePublicConfig } from "@/lib/supabase/config";
import {
  SUPPORT_TOKEN_COOKIE_NAME,
  SUPPORT_TOKEN_HEADER_NAME,
} from "@/lib/super-admin/super-admin-utils";

/**
 * Creates a read-safe Supabase client for Server Components and Route Handlers.
 * - On web: uses SSR cookies (+ optional httpOnly support session header).
 * - On Capacitor mobile: accepts `Authorization: Bearer <jwt>` when present,
 *   enforcing RLS and authoritative `supabase.auth.getUser()` verification.
 */
export async function createSupabaseServerClient() {
  const { url, publishableKey } = requireSupabasePublicConfig();
  const headerStore = await headers();
  const authHeader = headerStore.get("authorization") ?? "";
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  if (bearerMatch?.[1]) {
    return createClient(url, publishableKey, {
      global: {
        headers: {
          Authorization: `Bearer ${bearerMatch[1].trim()}`,
        },
      },
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }

  const cookieStore = await cookies();
  const supportToken =
    cookieStore.get(SUPPORT_TOKEN_COOKIE_NAME)?.value?.trim() || "";

  return createServerClient(url, publishableKey, {
    ...(supportToken
      ? {
          global: {
            headers: {
              [SUPPORT_TOKEN_HEADER_NAME]: supportToken,
            },
          },
        }
      : {}),
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options),
          );
        } catch {
          // Called inside a Server Component render where headers are immutable.
        }
      },
    },
  });
}

