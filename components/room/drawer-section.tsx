"use client";

import { useId, useState } from "react";

interface DrawerSectionProps {
  title: string;
  eyebrow?: string;
  badge?: React.ReactNode;
  summary?: React.ReactNode;
  accentColor?: string;
  width?: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}

export function DrawerSection({
  title,
  eyebrow,
  badge,
  summary,
  accentColor = "var(--border)",
  defaultOpen = false,
  children,
}: DrawerSectionProps) {
  const bodyId = useId();
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div
      style={{
        border: `1px solid ${accentColor}`,
        borderRadius: "16px",
        overflow: "hidden",
        background: "var(--surface-card)",
      }}
    >
      {/* Trigger header — always visible */}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((v) => !v)}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          gap: "0.75rem",
          padding: "0.9rem 1.2rem",
          background: open
            ? `color-mix(in srgb, ${accentColor} 60%, transparent)`
            : "transparent",
          border: "none",
          borderBottom: open ? `1px solid ${accentColor}` : "none",
          cursor: "pointer",
          textAlign: "left",
          transition: "background 0.15s",
          flexWrap: "wrap",
        }}
      >
        {eyebrow && (
          <span className="eyebrow" style={{ fontSize: "0.72rem" }}>
            {eyebrow}
          </span>
        )}
        <span
          style={{ fontWeight: 600, fontSize: "1rem", flex: 1, color: "var(--foreground, #fff)", minWidth: 0 }}
        >
          {title}
        </span>
        {summary && (
          <span style={{ fontSize: "0.82rem", color: "var(--muted)" }}>{summary}</span>
        )}
        {badge && <span>{badge}</span>}
        {/* Chevron */}
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          style={{
            transition: "transform 0.2s ease",
            transform: open ? "rotate(180deg)" : "rotate(0deg)",
            opacity: 0.6,
            flexShrink: 0,
          }}
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {/* Collapsible body */}
      {open && (
        <div id={bodyId} style={{ padding: "1.2rem" }}>
          {children}
        </div>
      )}
    </div>
  );
}
