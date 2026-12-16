"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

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

type Source = "copy" | "link";

/** Which source won for each link host, in this browser, and when. */
const CHOICE_KEY = "sfl-photo-source";
/** Networks change: race a host again after a day. */
const CHOICE_TTL_MS = 24 * 60 * 60 * 1000;
let choices: Record<string, { pick: Source; at: number }> | null = null;
/** Host -> the player whose photo is racing for it. One race per host at a time. */
const racing = new Map<string, string>();

function readChoices() {
  if (choices) return choices;
  try {
    choices = JSON.parse(window.localStorage.getItem(CHOICE_KEY) ?? "{}") ?? {};
  } catch {
    choices = {};
  }
  return choices!;
}

function decided(host: string): Source | undefined {
  const choice = readChoices()[host];
  return choice && Date.now() - choice.at < CHOICE_TTL_MS ? choice.pick : undefined;
}

function remember(host: string, pick: Source) {
  readChoices()[host] = { pick, at: Date.now() };
  try {
    window.localStorage.setItem(CHOICE_KEY, JSON.stringify(choices));
  } catch {
    // Private mode: the choice lasts for this page only.
  }
}

const noSubscribe = () => () => {};

type PhotoProps = {
  name: string;
  /** photoLink: the public source of the photo, used when it loads faster than our copy. */
  card: (Pick<PlayerCard, "uid" | "photoUrl"> & { photoLink?: string | null }) | undefined;
  size?: number | string;
  /** For the player on the block: load the photo before anything else. */
  eager?: boolean;
};

/**
 * The player's photo, or the avatar when there is none or none loads.
 *
 * A player can have two sources of the same picture: our copy in Storage and the public
 * link it came from. Which one is faster depends on the viewer's network. Loading both
 * every time would make each photo cost two downloads, so the browser races them once
 * per link host, remembers the winner for a day and then loads only the winner. The
 * other source is the fallback when the winner fails.
 */
export function PlayerPhoto(props: PhotoProps) {
  const { card, name } = props;
  // A new player or a new picture starts afresh.
  return <SourcedPhoto key={`${card?.uid ?? name}|${card?.photoUrl ?? ""}|${card?.photoLink ?? ""}`} {...props} />;
}

function SourcedPhoto({ name, card, size = 38, eager = false }: PhotoProps) {
  const id = card?.uid || name;
  const copy = card?.photoUrl || null;
  const link = card?.photoLink || null;
  // False while the server renders and while the browser hydrates that HTML: browser
  // storage is not readable then, and both renders must agree. Our copy goes first there.
  const onClient = useSyncExternalStore(noSubscribe, () => true, () => false);
  const [plan] = useState(() => {
    const host = copy && link ? hostOf(link) : null;
    if (!onClient || !host) return { order: [copy, link], host, race: false };
    const pick = decided(host);
    if (pick === "link") return { order: [link, copy], host, race: false };
    if (pick === "copy") return { order: [copy, link], host, race: false };
    const free = !racing.has(host) || racing.get(host) === id;
    if (free) racing.set(host, id);
    return { order: [copy, link], host, race: free };
  });
  const [shown, setShown] = useState<string | null>(null);
  const [failed, setFailed] = useState<string[]>([]);

  // A photo that leaves the screen mid-race frees the host for the next one.
  useEffect(() => () => {
    if (plan.host && racing.get(plan.host) === id) racing.delete(plan.host);
  }, [plan.host, id]);

  const candidates = plan.order.filter((s): s is string => Boolean(s) && !failed.includes(s!));
  const loading = shown ? [shown] : plan.race ? candidates : candidates.slice(0, 1);

  return (
    <span className="player-photo" style={{ width: size, height: size }}>
      {loading.length === 0 ? (
        <Avatar name={name} seed={card?.uid ?? name} />
      ) : (
        loading.map((src) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            // While two race, both are hidden: only the one that stays gets the name.
            alt={loading.length === 1 ? name : ""}
            decoding="async"
            fetchPriority={eager ? "high" : undefined}
            key={src}
            loading={eager ? "eager" : "lazy"}
            onError={() => {
              setShown((current) => (current === src ? null : current));
              setFailed((list) => [...list, src]);
              // A failed file says nothing about which host is faster: no winner.
              if (plan.race && plan.host && racing.get(plan.host) === id) racing.delete(plan.host);
            }}
            onLoad={(event) => {
              if (shown) return;
              if (loading.length > 1 && plan.host) {
                remember(plan.host, src === link ? "link" : "copy");
                racing.delete(plan.host);
                // Removing an <img> does not stop its download in Chrome; clearing src does.
                event.currentTarget.parentElement?.querySelectorAll("img").forEach((img) => {
                  if (img !== event.currentTarget) img.removeAttribute("src");
                });
              }
              setShown(src);
            }}
            // Some photo sites refuse pictures shown on other sites; without a referrer they serve them.
            referrerPolicy="no-referrer"
            src={src}
            style={loading.length > 1 ? { position: "absolute", opacity: 0 } : undefined}
          />
        ))
      )}
    </span>
  );
}

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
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
