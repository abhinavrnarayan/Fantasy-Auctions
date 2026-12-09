"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

interface ProfileAvatarViewerProps {
  avatarUrl: string | null;
  displayName: string;
  initials: string;
  avatarBg: string;
}

/**
 * Clickable profile avatar tile that opens a clean full-screen lightbox viewer when clicked.
 */
export function ProfileAvatarViewer({
  avatarUrl,
  displayName,
  initials,
  avatarBg,
}: ProfileAvatarViewerProps) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open]);

  if (!avatarUrl) {
    return (
      <div className="profile-avatar-xl" style={{ background: avatarBg }}>
        <span className="profile-avatar-initials">{initials}</span>
      </div>
    );
  }

  return (
    <>
      <button
        aria-label="View profile picture"
        className="profile-avatar-xl profile-avatar-trigger"
        style={{ background: avatarBg }}
        title="Click to view profile picture"
        type="button"
        onClick={() => setOpen(true)}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          alt={displayName || "Profile picture"}
          className="profile-avatar-img"
          src={avatarUrl}
        />
        <span aria-hidden="true" className="profile-avatar-view-badge">
          View
        </span>
      </button>

      {mounted && open
        ? createPortal(
            <div
              aria-label="Profile picture viewer"
              aria-modal="true"
              className="profile-lightbox-backdrop"
              role="dialog"
              onClick={() => setOpen(false)}
            >
              <div
                className="profile-lightbox-card"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="profile-lightbox-header">
                  <strong>{displayName || "Profile picture"}</strong>
                  <button
                    aria-label="Close image viewer"
                    className="button ghost"
                    style={{ minHeight: "34px", padding: "0.3rem 0.75rem", fontSize: "0.82rem" }}
                    type="button"
                    onClick={() => setOpen(false)}
                  >
                    Close
                  </button>
                </div>
                <div className="profile-lightbox-frame">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    alt={displayName || "Profile picture"}
                    className="profile-lightbox-img"
                    src={avatarUrl}
                  />
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
