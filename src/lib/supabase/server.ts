import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies, headers } from "next/headers";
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
  const requestHeaders = await headers();
  const authorization = requestHeaders.get("authorization")?.trim() ?? "";
  const bearerAuthorization = /^Bearer\\s+\\S+$/i.test(authorization)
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

