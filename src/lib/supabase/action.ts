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
  const bearerToken = /^Bearer\s+\S+$/i.test(authorization) ? authorization.slice(7).trim() : "";
  const projectRef = new URL(url).hostname.split(".")[0];
  const authCookieName = "sb-" + projectRef + "-auth-token";
  const existingCookies = cookieStore.getAll();
  const hasSupabaseAuthCookie = existingCookies.some((cookie) => cookie.name === authCookieName || cookie.name.startsWith(authCookieName + "."));
  let bearerCookie = null;
  if (bearerToken && !hasSupabaseAuthCookie) {
    try {
      const payload = JSON.parse(Buffer.from(bearerToken.split(".")[1] ?? "", "base64url").toString("utf8"));
      const expiresAt = typeof payload.exp === "number" ? payload.exp : 0;
      const now = Math.floor(Date.now() / 1000);
      const session = { access_token: bearerToken, refresh_token: "", token_type: "bearer", expires_at: expiresAt, expires_in: Math.max(0, expiresAt - now) };
      bearerCookie = { name: authCookieName, value: "base64-" + Buffer.from(JSON.stringify(session)).toString("base64url") };
    } catch {
      bearerCookie = null;
    }
  }
  const supportToken =
    cookieStore.get(SUPPORT_TOKEN_COOKIE_NAME)?.value?.trim() || "";

  const globalHeaders: Record<string, string> = {};
  if (bearerToken) globalHeaders.Authorization = "Bearer " + bearerToken;
  if (supportToken) globalHeaders[SUPPORT_TOKEN_HEADER_NAME] = supportToken;

  return createServerClient(url, publishableKey, {
    ...(Object.keys(globalHeaders).length > 0
      ? { global: { headers: globalHeaders } }
      : {}),
    cookies: {
      getAll() {
        return bearerCookie ? [...existingCookies, bearerCookie] : existingCookies;
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value, options }) =>
          cookieStore.set(name, value, options),
        );
      },
    },
  });
}

