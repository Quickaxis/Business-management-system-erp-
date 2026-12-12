import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies, headers } from "next/headers";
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
  const requestHeaders = await headers();
  const authorization = requestHeaders.get("authorization")?.trim() ?? "";
  const bearerAuthorization = /^Bearer\s+\S+$/i.test(authorization)
    ? authorization
    : "";
  const supportToken =
    cookieStore.get(SUPPORT_TOKEN_COOKIE_NAME)?.value?.trim() || "";

  const globalHeaders: Record<string, string> = {};
  if (bearerAuthorization) globalHeaders.Authorization = bearerAuthorization;
  if (supportToken) globalHeaders[SUPPORT_TOKEN_HEADER_NAME] = supportToken;

  return createServerClient(url, publishableKey, {
    ...(Object.keys(globalHeaders).length > 0
      ? { global: { headers: globalHeaders } }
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

