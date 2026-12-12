import * as React from "react";
import { navigateMobile, resolveLinkHref } from "./next-navigation.ts";

export interface LinkProps
  extends Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  href?: string | { pathname?: string; query?: Record<string, string> } | null;
  replace?: boolean;
  prefetch?: boolean;
  scroll?: boolean;
}

export const resolveHref = resolveLinkHref;

export function useLinkStatus(): { pending: boolean } {
  return { pending: false };
}

const Link = React.forwardRef<HTMLAnchorElement, LinkProps>(function Link(
  { href, replace, onClick, children, ...rest },
  ref,
) {
  const resolved = resolveHref(href);
  const isExternal =
    resolved.startsWith("http://") ||
    resolved.startsWith("https://") ||
    resolved.startsWith("mailto:") ||
    resolved.startsWith("tel:");

  const handleClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || isExternal) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    e.preventDefault();
    navigateMobile(resolved, Boolean(replace));
  };

  return (
    <a
      ref={ref}
      href={isExternal ? resolved : `#${resolved.startsWith("/") ? resolved : `/${resolved}`}`}
      onClick={handleClick}
      {...rest}
    >
      {children}
    </a>
  );
});

export default Link;
