import type { MoneyReportingSummary, MonthlyCashFlowPoint } from "../types/workspace.ts";
import { getMobileSupabase } from "./shims/actions/supabase-client.ts";

let installed = false;
let latestReportingSnapshot: {
  monthlyCashFlow: MonthlyCashFlowPoint[];
  moneyReporting: MoneyReportingSummary;
  attentionCounts: { pendingTasksCount: number; attentionLeadsCount: number };
} | null = null;

export function setMobileApiReportingSnapshot(snapshot: {
  monthlyCashFlow: MonthlyCashFlowPoint[];
  moneyReporting: MoneyReportingSummary;
  attentionCounts: { pendingTasksCount: number; attentionLeadsCount: number };
}): void {
  latestReportingSnapshot = snapshot;
}

export function getMobileApiBaseUrl(): string {
  const raw =
    process.env.NEXT_PUBLIC_SITE_URL ||
    process.env.CAPACITOR_SERVER_URL ||
    "https://bgms-pearl.vercel.app";
  return raw.replace(/\/+$/, "");
}

export function resolveMobileApiUrl(
  rawUrl: string,
  apiBaseUrl = getMobileApiBaseUrl(),
): string | null {
  if (!rawUrl) return null;
  if (rawUrl.startsWith("/api/")) {
    return `${apiBaseUrl}${rawUrl}`;
  }
  try {
    const parsed = new URL(rawUrl, "https://localhost");
    if (
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") &&
      parsed.pathname.startsWith("/api/")
    ) {
      return `${apiBaseUrl}${parsed.pathname}${parsed.search}`;
    }
  } catch {
    // Not a URL
  }
  return null;
}

async function getBearerToken(): Promise<string | null> {
  try {
    const supabase = getMobileSupabase();
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.access_token) return null;

    const nowSec = Math.floor(Date.now() / 1000);
    if (
      typeof session.expires_at === "number" &&
      session.expires_at - nowSec <= 60
    ) {
      const { data: refreshed } = await supabase.auth.refreshSession();
      if (refreshed.session?.access_token) {
        return refreshed.session.access_token;
      }
    }
    return session.access_token;
  } catch {
    return null;
  }
}

function buildFallbackJsonResponse(urlPath: string): Response | null {
  if (urlPath.startsWith("/api/money/reporting") && latestReportingSnapshot) {
    const u = new URL(urlPath, "https://localhost");
    if (u.searchParams.get("seriesOnly") === "1") {
      return new Response(
        JSON.stringify({
          monthlyCashFlow: latestReportingSnapshot.monthlyCashFlow,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(JSON.stringify(latestReportingSnapshot.moneyReporting), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (
    urlPath.startsWith("/api/workspace/attention-counts") &&
    latestReportingSnapshot
  ) {
    return new Response(
      JSON.stringify(latestReportingSnapshot.attentionCounts),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  if (urlPath.startsWith("/api/notifications")) {
    return new Response(JSON.stringify({ notifications: [], unreadCount: 0 }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  return null;
}

export function installMobileApiBridge(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;

  const origFetch = window.fetch.bind(window);
  const apiBaseUrl = getMobileApiBaseUrl();

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    const rewritten = resolveMobileApiUrl(rawUrl, apiBaseUrl);
    if (!rewritten) {
      return origFetch(input, init);
    }

    const token = await getBearerToken();
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    if (token && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${token}`);
    }

    const relativeApiPath = new URL(rewritten).pathname + new URL(rewritten).search;

    try {
      const res = await origFetch(rewritten, {
        ...init,
        headers,
      });
      const ct = res.headers.get("content-type") ?? "";
      if (!res.ok) {
        console.warn("[BizFlow API] fetch failed", {
          url: rewritten,
          status: res.status,
          contentType: ct,
        });
      }
      if (res.ok && ct.includes("application/json")) {
        return res;
      }
      const fallback = buildFallbackJsonResponse(relativeApiPath);
      if (fallback) {
        return fallback;
      }
      return res;
    } catch (err) {
      console.warn("[BizFlow API] fetch network error", {
        url: rewritten,
        error: err instanceof Error ? err.message : String(err),
      });
      const fallback = buildFallbackJsonResponse(relativeApiPath);
      if (fallback) {
        return fallback;
      }
      throw err;
    }
  };

  // Patch XMLHttpRequest for multipart upload progress (AI Payment Scanner, Voice Lead Capture)
  const XHR = window.XMLHttpRequest;
  if (!XHR) return;

  const origOpen = XHR.prototype.open;
  const origSend = XHR.prototype.send;
  const origSetHeader = XHR.prototype.setRequestHeader;
  const xhrMeta = new WeakMap<
    XMLHttpRequest,
    { isApi: boolean; hasAuthHeader: boolean; method: string; url: string }
  >();

  XHR.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    asyncFlag?: boolean,
    username?: string | null,
    password?: string | null,
  ) {
    const rawUrl = typeof url === "string" ? url : url.toString();
    const rewritten = resolveMobileApiUrl(rawUrl, apiBaseUrl);
    xhrMeta.set(this, {
      isApi: Boolean(rewritten),
      hasAuthHeader: false,
      method,
      url: rewritten ?? rawUrl,
    });
    return origOpen.call(
      this,
      method,
      rewritten ?? rawUrl,
      asyncFlag ?? true,
      username ?? null,
      password ?? null,
    );
  };

  XHR.prototype.setRequestHeader = function (
    this: XMLHttpRequest,
    name: string,
    value: string,
  ) {
    const meta = xhrMeta.get(this);
    if (meta && name.toLowerCase() === "authorization") {
      meta.hasAuthHeader = true;
    }
    return origSetHeader.call(this, name, value);
  };

  XHR.prototype.send = function (
    this: XMLHttpRequest,
    body?: Document | XMLHttpRequestBodyInit | null,
  ) {
    const meta = xhrMeta.get(this);
    if (!meta?.isApi || meta.hasAuthHeader) {
      return origSend.call(this, body);
    }
    this.addEventListener("loadend", () => {
      if (this.status === 0 || this.status >= 400) {
        console.warn("[BizFlow API] XHR error/non-2xx", {
          method: meta.method,
          url: meta.url,
          status: this.status,
          contentType: this.getResponseHeader("content-type") ?? "",
        });
      }
    });
    void getBearerToken()
      .catch(() => null)
      .then((token) => {
        if (token) {
          try {
            origSetHeader.call(this, "Authorization", `Bearer ${token}`);
          } catch {
            // Ignore if XHR state changed
          }
        }
        origSend.call(this, body);
      });
  };
}
