"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

const AVATAR_GRADIENTS = [
  "linear-gradient(135deg, #d47348, #9a4726)",
  "linear-gradient(135deg, #84a57d, #556e50)",
  "linear-gradient(135deg, #c7a96b, #8a7241)",
  "linear-gradient(135deg, #9e6a52, #634031)",
  "linear-gradient(135deg, #6d7f74, #445249)",
  "linear-gradient(135deg, #b85b33, #7a391e)",
];

function getInitials(name: string | null | undefined): string {
  const clean = (name ?? "").trim();
  if (!clean) return "?";
  const parts = clean.split(/[\s_-]+/).filter(Boolean);
  return parts
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
}

function getBg(seed: string | null | undefined): string {
  const s = seed || "a";
  let acc = 0;
  for (let i = 0; i < s.length; i += 1) {
    acc += s.charCodeAt(i);
  }
  return AVATAR_GRADIENTS[acc % AVATAR_GRADIENTS.length];
}

export interface UserAvatarProps {
  avatarUrl?: string | null;
  name?: string | null;
  userId?: string | null;
  teamName?: string | null;
  teamShortCode?: string | null;
  roleLabel?: string | null;
  size?: number;
  clickable?: boolean;
  className?: string;
}

/**
 * Circular user profile avatar (photo or monogram) that opens a profile card
 * showing full picture, display name, role, and team name/acronym when clicked.
 */
export function UserAvatar({
  avatarUrl,
  name,
  userId,
  teamName,
  teamShortCode,
  roleLabel,
  size = 28,
  clickable = true,
  className,
}: UserAvatarProps) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const displayName = (name ?? "").trim() || "Member";
  const initials = getInitials(displayName);
  const bg = getBg(userId ?? displayName);
  const titleText = teamShortCode && teamName
    ? `${displayName} · ${teamName} (${teamShortCode})`
    : displayName;

  const avatarVisual = (
    <span
      className={`user-avatar-chip${clickable ? " is-clickable" : ""}${className ? ` ${className}` : ""}`}
      style={{
        width: `${size}px`,
        height: `${size}px`,
        background: avatarUrl ? "var(--surface-inset)" : bg,
        fontSize: `${Math.max(10, Math.round(size * 0.38))}px`,
      }}
    >
      {avatarUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          alt={displayName}
          className="user-avatar-img"
          src={avatarUrl}
        />
      ) : (
        <span className="user-avatar-initials">{initials}</span>
      )}
    </span>
  );

  if (!clickable) {
    return avatarVisual;
  }

  return (
    <>
      <span
        aria-label={`View profile of ${titleText}`}
        className="user-avatar-trigger"
        role="button"
        tabIndex={0}
        title={`View profile · ${titleText}`}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            setOpen(true);
          }
        }}
      >
        {avatarVisual}
      </span>

      {mounted && open
        ? createPortal(
            <div
              aria-label={`${displayName} profile`}
              aria-modal="true"
              className="profile-lightbox-backdrop"
              role="dialog"
              onClick={(event) => {
                event.stopPropagation();
                setOpen(false);
              }}
            >
              <div
                className="profile-lightbox-card user-profile-modal-card"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="profile-lightbox-header">
                  <div style={{ minWidth: 0 }}>
                    <strong style={{ display: "block", fontSize: "1.05rem" }}>
                      {displayName}
                    </strong>
                    {teamName ? (
                      <div
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "0.4rem",
                          marginTop: "0.3rem",
                          flexWrap: "wrap",
                        }}
                      >
                        {teamShortCode ? (
                          <span className="user-profile-acronym">{teamShortCode}</span>
                        ) : null}
                        <span className="subtle" style={{ fontSize: "0.84rem" }}>
                          {teamName}
                        </span>
                      </div>
                    ) : null}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                    {roleLabel ? <span className="pill">{roleLabel}</span> : null}
                    <button
                      aria-label="Close profile viewer"
                      className="button ghost"
                      style={{ minHeight: "34px", padding: "0.3rem 0.75rem", fontSize: "0.82rem" }}
                      type="button"
                      onClick={() => setOpen(false)}
                    >
                      Close
                    </button>
                  </div>
                </div>

                {avatarUrl ? (
                  <div className="profile-lightbox-frame">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      alt={displayName}
                      className="profile-lightbox-img"
                      src={avatarUrl}
                    />
                  </div>
                ) : (
                  <div className="user-profile-empty-photo">
                    <div
                      className="user-profile-empty-avatar"
                      style={{ background: bg }}
                    >
                      {initials}
                    </div>
                    <span className="subtle" style={{ fontSize: "0.85rem" }}>
                      No profile photo uploaded yet
                    </span>
                  </div>
                )}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
