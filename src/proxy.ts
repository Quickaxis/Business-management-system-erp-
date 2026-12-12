import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { getSupabasePublicConfig } from "@/lib/supabase/config";

const PUBLIC_AUTH_ROUTES = new Set([
  "/login",
  "/forgot-password",
  "/reset-password",
  "/auth/callback",
  "/auth/confirm",
  "/auth/error",
  "/api/version",
]);

const CRON_API_ROUTES = new Set([
  "/api/notifications/cron",
  "/api/recurring/cron",
]);

const REDIRECT_IF_AUTHENTICATED = new Set([
  "/login",
  "/forgot-password",
]);

const AUTH_REFRESH_LEEWAY_SECONDS = 90;

const ALLOWED_MOBILE_ORIGINS = new Set([
  "https://localhost",
  "http://localhost",
  "capacitor://localhost",
]);

function applyMobileCorsHeaders(
  response: NextResponse,
  origin: string | null,
): NextResponse {
  if (origin && ALLOWED_MOBILE_ORIGINS.has(origin)) {
    response.headers.set("Access-Control-Allow-Origin", origin);
    response.headers.set("Access-Control-Allow-Credentials", "true");
    response.headers.set(
      "Access-Control-Allow-Methods",
      "GET, POST, PATCH, PUT, DELETE, OPTIONS",
    );
    response.headers.set(
      "Access-Control-Allow-Headers",
      "Authorization, Content-Type",
    );
    response.headers.set("Vary", "Origin");
  }
  return response;
}

function isPublicRoute(pathname: string): boolean {
  if (PUBLIC_AUTH_ROUTES.has(pathname)) return true;
  if (CRON_API_ROUTES.has(pathname)) return true;
  if (pathname.startsWith("/auth/")) return true;
  return false;
}

/**
 * Inspects Supabase SSR auth cookies locally to decide whether a token refresh
 * is needed in Proxy. Never used as an authorization bypass: all protected
 * Server Components, Actions, and API handlers still run `supabase.auth.getUser()`.
 */
function getSupabaseCookieState(request: NextRequest): {
  hasAuthCookie: boolean;
  needsRefresh: boolean;
} {
  const allCookies = request.cookies.getAll();
  const baseNames = new Set<string>();
  for (const c of allCookies) {
    if (
      !c.name.startsWith("sb-") ||
      (!c.name.endsWith("-auth-token") && !/-auth-token\.\d+$/.test(c.name))
    ) {
      continue;
    }
    const base = c.name.replace(/\.\d+$/, "");
    baseNames.add(base);
  }

  if (baseNames.size === 0) {
    return { hasAuthCookie: false, needsRefresh: false };
  }

  const cookieMap = new Map(allCookies.map((c) => [c.name, c.value]));
  for (const base of baseNames) {
    let raw = cookieMap.get(base);
    if (!raw) {
      const parts: string[] = [];
      for (let i = 0; i < 20; i += 1) {
        const chunk = cookieMap.get(`${base}.${i}`);
        if (chunk === undefined) break;
        parts.push(chunk);
      }
      raw = parts.join("");
    }
    if (!raw) continue;

    try {
      const decodedSession = raw.startsWith("base64-")
        ? Buffer.from(raw.slice(7), "base64url").toString("utf8")
        : raw;
      const parsed = JSON.parse(decodedSession) as {
        access_token?: string;
        expires_at?: number;
      };
      let exp = typeof parsed.expires_at === "number" ? parsed.expires_at : 0;
      if (!exp && typeof parsed.access_token === "string") {
        const payloadPart = parsed.access_token.split(".")[1];
        if (payloadPart) {
          const payload = JSON.parse(
            Buffer.from(payloadPart, "base64url").toString("utf8"),
          ) as { exp?: number };
          if (typeof payload.exp === "number") exp = payload.exp;
        }
      }
      const nowSeconds = Math.floor(Date.now() / 1000);
      return {
        hasAuthCookie: true,
        needsRefresh: !exp || exp - nowSeconds <= AUTH_REFRESH_LEEWAY_SECONDS,
      };
    } catch {
      return { hasAuthCookie: true, needsRefresh: true };
    }
  }

  return { hasAuthCookie: false, needsRefresh: false };
}

/**
 * Next.js 16 Proxy entrypoint.
 * Handles fast unauthenticated redirects and refreshes expiring Supabase Auth
 * cookies without duplicating `getUser()` HTTPS calls on active fresh sessions.
 */
export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const origin = request.headers.get("origin");

  if (pathname.startsWith("/api/") && request.method === "OPTIONS") {
    return applyMobileCorsHeaders(new NextResponse(null, { status: 204 }), origin);
  }

  const config = getSupabasePublicConfig();

  // When Supabase env vars are not configured yet, block protected routes safely
  // by sending users to /login (which displays the missing configuration notice).
  if (!config) {
    if (pathname.startsWith("/api/")) {
      return applyMobileCorsHeaders(
        NextResponse.json(
          { error: "Supabase is not configured." },
          { status: 503 },
        ),
        origin,
      );
    }
    if (!isPublicRoute(pathname)) {
      const loginUrl = new URL("/login", request.url);
      loginUrl.searchParams.set("next", `${pathname}${search}`);
      return NextResponse.redirect(loginUrl);
    }
    return NextResponse.next({ request });
  }

  const cookieState = getSupabaseCookieState(request);
  const publicRoute = isPublicRoute(pathname);
  const hasBearerAuth =
    pathname.startsWith("/api/") &&
    /^Bearer\s+\S+/i.test(request.headers.get("authorization") ?? "");

  // Fast path 1: No auth cookie on protected routes -> immediate redirect / 401
  // (API routes with Authorization: Bearer <jwt> pass through to authoritative getUser() in the handler)
  if (!cookieState.hasAuthCookie) {
    if (hasBearerAuth) {
      return applyMobileCorsHeaders(NextResponse.next({ request }), origin);
    }
    if (!publicRoute) {
      if (pathname.startsWith("/api/")) {
        return applyMobileCorsHeaders(
          NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
          origin,
        );
      }
      const loginUrl = new URL("/login", request.url);
      if (pathname !== "/") {
        loginUrl.searchParams.set("next", `${pathname}${search}`);
      }
      return NextResponse.redirect(loginUrl);
    }
    return applyMobileCorsHeaders(NextResponse.next({ request }), origin);
  }

  // Fast path 2: Fresh access token on protected route -> skip duplicate Auth RTT in Proxy;
  // Server Components (requireAuthenticatedAppContext) and API routes still run authoritative getUser().
  if (!publicRoute && !cookieState.needsRefresh) {
    const res = NextResponse.next({ request });
    return pathname.startsWith("/api/")
      ? applyMobileCorsHeaders(res, origin)
      : res;
  }

  // Only hit Supabase Auth in Proxy when cookie refresh is near/due or on auth redirect routes
  let response = NextResponse.next({
    request,
  });

  const supabase = createServerClient(config.url, config.publishableKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) =>
          request.cookies.set(name, value),
        );
        response = NextResponse.next({
          request,
        });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options),
        );
      },
    },
  });

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user && !publicRoute) {
    if (pathname.startsWith("/api/")) {
      return applyMobileCorsHeaders(
        NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
        origin,
      );
    }
    const loginUrl = new URL("/login", request.url);
    if (pathname !== "/") {
      loginUrl.searchParams.set("next", `${pathname}${search}`);
    }
    return NextResponse.redirect(loginUrl);
  }

  if (user && REDIRECT_IF_AUTHENTICATED.has(pathname)) {
    return NextResponse.redirect(new URL("/", request.url));
  }

  return pathname.startsWith("/api/")
    ? applyMobileCorsHeaders(response, origin)
    : response;
}

export const config = {
  matcher: [
    /*
     * Match all request paths except static files, Next.js internals, and PWA assets.
     */
    "/((?!_next/static|_next/image|favicon\\.ico|manifest\\.webmanifest|sw\\.js|icons/|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};

