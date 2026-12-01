import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { requireSupabasePublicConfig } from "@/lib/supabase/config";
import {
  SUPPORT_TOKEN_COOKIE_NAME,
  SUPPORT_TOKEN_HEADER_NAME,
} from "@/lib/super-admin/super-admin-utils";

/**
 * Creates a Supabase client for Server Actions and Route Handlers where cookies are writable.
 * Attaches the server-only support session header when an httpOnly support token is present.
 */
export async function createSupabaseActionClient() {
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
        cookiesToSet.forEach(({ name, value, options }) =>
          cookieStore.set(name, value, options),
        );
      },
    },
  });
}

