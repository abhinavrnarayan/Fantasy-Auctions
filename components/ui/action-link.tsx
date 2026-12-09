"use client";

import Link, { type LinkProps } from "next/link";
import { usePathname } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";

interface ActionLinkProps extends LinkProps {
  children: ReactNode;
  className?: string;
  pendingLabel?: string;
  onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
  "aria-label"?: string;
  title?: string;
}

/**
 * Button-styled Next.js Link that gives immediate tactile & spinner feedback
 * during client/server route transitions (such as Home -> Sign in / Lobby).
 */
export function ActionLink({
  children,
  className = "button",
  href,
  pendingLabel,
  onClick,
  ...rest
}: ActionLinkProps) {
  const pathname = usePathname();
  const [pending, setPending] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    setPending(false);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, [pathname]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const targetPath =
    typeof href === "string"
      ? href.split("?")[0]?.split("#")[0] || href
      : href.pathname ?? "";

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented) return;
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    if (targetPath && targetPath === pathname) return;

    setPending(true);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setPending(false);
      timerRef.current = null;
    }, 7000);
  };

  return (
    <Link
      {...rest}
      aria-busy={pending || undefined}
      className={`${className}${pending ? " is-pending" : ""}`}
      href={href}
      onClick={handleClick}
    >
      {pending ? (
        <>
          <span aria-hidden="true" className="btn-spinner" />
          <span>{pendingLabel ?? children}</span>
        </>
      ) : (
        children
      )}
    </Link>
  );
}
