import { useEffect, useState } from "react";

type RouterListener = () => void;

const listeners = new Set<RouterListener>();
const refreshListeners = new Set<RouterListener>();

let currentHref =
  typeof window !== "undefined" && window.location.hash.startsWith("#/")
    ? window.location.hash.slice(1)
    : "/";

function parseHref(href: string): { pathname: string; search: string } {
  const clean = href.startsWith("#") ? href.slice(1) : href;
  const normalized = clean.startsWith("/") ? clean : `/${clean}`;
  const qIdx = normalized.indexOf("?");
  if (qIdx === -1) {
    return { pathname: normalized || "/", search: "" };
  }
  return {
    pathname: normalized.slice(0, qIdx) || "/",
    search: normalized.slice(qIdx + 1),
  };
}

function notify() {
  for (const l of listeners) l();
}

export function getMobileHref(): string {
  return currentHref;
}

export function navigateMobile(href: string, replace = false): void {
  const next = href.startsWith("#") ? href.slice(1) : href;
  const normalized = next.startsWith("/") ? next : `/${next}`;
  if (normalized === currentHref) return;
  currentHref = normalized;
  if (typeof window !== "undefined") {
    if (replace) {
      window.location.replace(`#${normalized}`);
    } else {
      window.location.hash = normalized;
    }
    window.scrollTo({ top: 0 });
  }
  notify();
}

export function triggerMobileRefresh(): void {
  for (const l of refreshListeners) l();
}

export function subscribeMobileRefresh(fn: RouterListener): () => void {
  refreshListeners.add(fn);
  return () => {
    refreshListeners.delete(fn);
  };
}

if (typeof window !== "undefined") {
  window.addEventListener("hashchange", () => {
    const next = window.location.hash.startsWith("#/")
      ? window.location.hash.slice(1)
      : "/";
    if (next !== currentHref) {
      currentHref = next;
      notify();
    }
  });
}

function useMobileLocationState() {
  const [href, setHref] = useState(currentHref);
  useEffect(() => {
    const fn = () => setHref(currentHref);
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }, []);
  return parseHref(href);
}

export function usePathname(): string {
  return useMobileLocationState().pathname || "/";
}

export function useSearchParams(): URLSearchParams {
  const { search } = useMobileLocationState();
  return new URLSearchParams(search);
}

export function resolveLinkHref(
  href?: string | { pathname?: string; query?: Record<string, string> } | null,
): string {
  if (!href) return "/";
  if (typeof href === "string") return href;
  const base = href.pathname ?? "/";
  if (!href.query) return base;
  const params = new URLSearchParams(href.query);
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

export function useParams(): Record<string, string> {
  return {};
}

export function useRouter() {
  const { pathname, search } = useMobileLocationState();
  const query: Record<string, string> = {};
  if (search) {
    new URLSearchParams(search).forEach((v, k) => {
      query[k] = v;
    });
  }
  const asPath = search ? `${pathname}?${search}` : pathname;
  return {
    pathname: pathname || "/",
    asPath: asPath || "/",
    query,
    push(href: string) {
      navigateMobile(href || "/", false);
    },
    replace(href: string) {
      navigateMobile(href || "/", true);
    },
    back() {
      if (typeof window !== "undefined" && window.history.length > 1) {
        window.history.back();
      } else {
        navigateMobile("/", true);
      }
    },
    forward() {
      if (typeof window !== "undefined") {
        window.history.forward();
      }
    },
    refresh() {
      triggerMobileRefresh();
    },
    prefetch() {
      return Promise.resolve();
    },
  };
}
