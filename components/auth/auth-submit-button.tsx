"use client";

import type { CSSProperties, ReactNode } from "react";
import { useFormStatus } from "react-dom";

interface AuthSubmitButtonProps {
  label: string;
  pendingLabel: string;
  className?: string;
  style?: CSSProperties;
  icon?: ReactNode;
}

/**
 * Form submit button bound to React `useFormStatus` so Next.js Server Action
 * forms immediately disable and display a loading indicator on click.
 */
export function AuthSubmitButton({
  label,
  pendingLabel,
  className = "button",
  style,
  icon,
}: AuthSubmitButtonProps) {
  const { pending } = useFormStatus();

  return (
    <button
      aria-busy={pending}
      className={`${className}${pending ? " is-pending" : ""}`}
      disabled={pending}
      style={style}
      type="submit"
    >
      {pending ? (
        <>
          <span aria-hidden="true" className="btn-spinner" />
          <span>{pendingLabel}</span>
        </>
      ) : (
        <>
          {icon}
          {label}
        </>
      )}
    </button>
  );
}
