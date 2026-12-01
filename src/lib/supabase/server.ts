import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { requireSupabasePublicConfig } from "@/lib/supabase/config";
import {
  SUPPORT_TOKEN_COOKIE_NAME,
  SUPPORT_TOKEN_HEADER_NAME,
} from "@/lib/super-admin/super-admin-utils";

/**
 * Creates a read-safe Supabase client for Server Components.
 * Cookie writes during render are safely ignored; proxy.ts handles cookie refresh.
 * When an httpOnly support session token cookie is present, attaches it as a
 * server-only header so PostgreSQL RLS can verify the support session.
 */
export async function createSupabaseServerClient() {
  const { url, publishableKey } = requireSupabasePublicConfig();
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

