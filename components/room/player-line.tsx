"use client";

import { useState } from "react";

import { careerLine } from "@/lib/domain/career-stats";
import type { PlayerCard } from "@/lib/domain/types";

/** Background and shirt of the avatar. The player ID picks one, so a player keeps his colours. */
const AVATAR_COLORS = [
  ["#2a1f0a", "#f5b841"],
  ["#0a2236", "#38bdf8"],
  ["#092a22", "#34d399"],
  ["#2c1c0c", "#f59e0b"],
  ["#10203a", "#60a5fa"],
  ["#162a26", "#2dd4bf"],
];

/** Drawn for a player without a photo: a cricketer with a cap, and the initials on the shirt. */
function Avatar({ name, seed }: { name: string; seed: string }) {
  const [back, shirt] = AVATAR_COLORS[[...seed].reduce((sum, c) => sum + c.charCodeAt(0), 0) % AVATAR_COLORS.length]!;
  const words = name.trim().split(/\s+/);
  const initials = `${words[0]?.[0] ?? "?"}${words.length > 1 ? words.at(-1)![0] : ""}`.toUpperCase();
  return (
    <svg aria-label={name} height="100%" role="img" viewBox="0 0 100 100" width="100%">
      <rect fill={back} height="100" width="100" />
      <path d="M8 100C8 76 26 67 50 67s42 9 42 33z" fill={shirt} />
      <path d="M42 50h16v16c0 5-4 8-8 8s-8-3-8-8z" fill="#e6d9c6" />
      <ellipse cx="50" cy="40" fill="#f1e6d6" rx="17" ry="20" />
      <path d="M31 36c0-14 8-22 19-22s19 8 19 22z" fill={shirt} />
      <path d="M50 30h20c7 1 11 4 12 7H50z" fill={shirt} stroke={back} strokeWidth="1.5" />
      <text fill="#16120f" fontFamily="var(--font-display), sans-serif" fontSize="19" fontWeight="800" textAnchor="middle" x="50" y="94">
        {initials}
      </text>
    </svg>
  );
}

/** The player's photo from our own storage, or the avatar when there is none or it does not load. */
export function PlayerPhoto({
  name,
  card,
  size = 38,
  eager = false,
}: {
  name: string;
  card: Pick<PlayerCard, "uid" | "photoUrl"> | undefined;
  size?: number | string;
  /** For the player on the block: load the photo before anything else. */
  eager?: boolean;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const url = card?.photoUrl;
  return (
    <span className="player-photo" style={{ width: size, height: size }}>
      {url && url !== failedUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          alt={name}
          decoding="async"
          fetchPriority={eager ? "high" : undefined}
          loading={eager ? "eager" : "lazy"}
          onError={() => setFailedUrl(url)}
          src={url}
        />
      ) : (
        <Avatar name={name} seed={card?.uid ?? name} />
      )}
    </span>
  );
}

/** Role, IPL team and our player ID: "Bowler · CSK · PL-3F9A21C0". */
export function PlayerTeamAndId({ card, role }: { card: PlayerCard | undefined; role?: string }) {
  return (
    <>
      {role ? `${role} · ` : ""}{card?.team ?? "-"} · <span className="mono player-id">{card?.uid ?? "-"}</span>
    </>
  );
}

/**
 * A player in a room list. A room shows only this of a player: photo or avatar, name, role,
 * IPL team (or the former one, or "-"), our player ID and the stats.
 */
export function PlayerLine({
  name,
  role,
  card,
  size,
  stats = true,
}: {
  name: string;
  role: string;
  card: PlayerCard | undefined;
  size?: number;
  stats?: boolean;
}) {
  return (
    <span className="player-line">
      <PlayerPhoto card={card} name={name} size={size} />
      <span className="player-line-text">
        <span className="player-line-name">{name}</span>
        <span className="player-line-meta">
          <PlayerTeamAndId card={card} role={role} />
        </span>
        {stats ? <span className="player-line-meta">{careerLine(role, card?.career)}</span> : null}
      </span>
    </span>
  );
}
