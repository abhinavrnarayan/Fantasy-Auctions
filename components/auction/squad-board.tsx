"use client";

import { memo, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";

import type { AuctionPhase, Player, PlayerCard, PlayerCards, RoomMember, SquadEntry, Team } from "@/lib/domain/types";
import { UserAvatar } from "@/components/profile/user-avatar";
import { PlayerLine } from "@/components/room/player-line";
import { formatCurrencyShort } from "@/lib/utils";

export interface DroppedPlayerInfo {
  entryId: string;
  playerId: string;
  teamId: string;
  refund: number;
}

async function releasePlayer(
  roomCode: string,
  entryId: string,
): Promise<{ error: string | null }> {
  const res = await fetch(`/api/rooms/${roomCode}/squad/${entryId}`, { method: "DELETE" });
  const payload = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) return { error: payload.error ?? "Release failed." };
  return { error: null };
}

function PlayerRow({
  entry,
  player,
  card,
  canRelease,
  roomCode,
  onDropped,
}: {
  entry: SquadEntry;
  player: Player | null;
  card: PlayerCard | undefined;
  canRelease: boolean;
  roomCode: string;
  onDropped?: (info: DroppedPlayerInfo) => void;
}) {
  const router = useRouter();
  const [mounted, setMounted] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!confirmOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !pending) {
        setConfirmOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmOpen, pending]);

  async function handleRelease() {
    setPending(true);
    setError(null);
    const { error: releaseError } = await releasePlayer(roomCode, entry.id);
    if (releaseError) {
      setError(releaseError);
      setPending(false);
      return;
    }

    setConfirmOpen(false);
    setPending(false);
    onDropped?.({
      entryId: entry.id,
      playerId: entry.playerId,
      teamId: entry.teamId,
      refund: entry.purchasePrice,
    });
    router.refresh();
  }

  return (
    <>
      <div className="squad-player-row" style={{ gap: "0.4rem" }}>
        <span className="squad-player-name">
          <PlayerLine card={card} name={player?.name ?? "Unknown"} role={player?.role ?? ""} size={34} />
        </span>
        {entry.isRetained ? <span className="pill highlight" style={{ fontSize: "0.68rem", padding: "0.1rem 0.45rem" }}>Retained</span> : null}
        <span className="squad-player-price">{formatCurrencyShort(entry.purchasePrice)}</span>
        {canRelease ? (
          <button
            className="squad-drop-btn"
            disabled={pending}
            onClick={() => {
              setError(null);
              setConfirmOpen(true);
            }}
            title="Drop player"
            type="button"
          >
            Drop
          </button>
        ) : null}
        {error && !confirmOpen ? (
          <span style={{ fontSize: "0.72rem", color: "var(--danger-ink)" }}>{error}</span>
        ) : null}
      </div>

      {mounted && confirmOpen
        ? createPortal(
            <div
              className="app-modal-backdrop"
              onClick={() => {
                if (!pending) setConfirmOpen(false);
              }}
            >
              <div
                aria-modal="true"
                className="app-modal"
                role="dialog"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="app-modal-head">
                  <h3 style={{ margin: 0 }}>Drop player</h3>
                </div>
                <p className="subtle" style={{ margin: 0, lineHeight: 1.6 }}>
                  Remove <strong style={{ color: "var(--text)" }}>{player?.name ?? "this player"}</strong>{" "}
                  and return{" "}
                  <strong style={{ color: "var(--text)" }}>
                    {formatCurrencyShort(entry.purchasePrice)}
                  </strong>{" "}
                  back to the team purse?
                </p>
                {error ? <div className="notice warning">{error}</div> : null}
                <div className="app-modal-actions">
                  <button
                    className="button ghost"
                    disabled={pending}
                    type="button"
                    onClick={() => setConfirmOpen(false)}
                  >
                    Cancel
                  </button>
                  <button
                    className="button danger"
                    disabled={pending}
                    type="button"
                    onClick={() => void handleRelease()}
                  >
                    {pending ? "Dropping..." : "Confirm drop"}
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

function TeamSection({
  team,
  owner,
  entries,
  players,
  playerCards,
  canRelease,
  roomCode,
  onPlayerDropped,
}: {
  team: Team;
  owner: RoomMember | null;
  entries: SquadEntry[];
  players: Map<string, Player>;
  playerCards: PlayerCards;
  canRelease: boolean;
  roomCode: string;
  onPlayerDropped?: (info: DroppedPlayerInfo) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [localDroppedIds, setLocalDroppedIds] = useState<string[]>([]);
  const [localRefund, setLocalRefund] = useState(0);

  useEffect(() => {
    setLocalDroppedIds([]);
    setLocalRefund(0);
  }, [entries, team.purseRemaining]);

  const visibleEntries = entries.filter((entry) => !localDroppedIds.includes(entry.id));

  return (
    <div
      className="squad-team"
      style={{
        marginBottom: "0.5rem",
        borderRadius: "8px",
        overflow: "hidden",
        border: "1px solid var(--border)",
        background: "var(--surface-inset)",
      }}
    >
      <button
        aria-label={`${team.name} (${visibleEntries.length} of ${team.squadLimit} players)`}
        className="squad-team-header"
        onClick={() => setExpanded(!expanded)}
        style={{
          width: "100%",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          padding: "0.75rem 1rem",
          border: "none",
          background: "transparent",
          cursor: "pointer",
          textAlign: "left",
          transition: "background 0.2s",
          flexWrap: "wrap",
          gap: "0.5rem",
        }}
        title={team.name}
        type="button"
      >
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", minWidth: 0 }}>
          <UserAvatar
            clickable={false} // it sits inside the header button
            avatarUrl={owner?.avatarUrl}
            name={owner?.displayName ?? owner?.email ?? team.name}
            roleLabel={owner ? (owner.isAdmin ? "Admin" : "Owner") : undefined}
            size={26}
            teamName={team.name}
            teamShortCode={team.shortCode}
            userId={owner?.userId ?? team.id}
          />
          <span
            className="squad-shortcode"
            style={{
              padding: "0.22rem 0.55rem",
              background: "var(--primary)",
              color: "var(--ink-on-primary)",
              borderRadius: "4px",
              fontSize: "0.78rem",
              fontWeight: "bold",
            }}
          >
            {team.shortCode}
          </span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", flexShrink: 0 }}>
          <span className="subtle" style={{ fontSize: "0.8rem", color: "var(--muted)" }}>
            {visibleEntries.length}/{team.squadLimit} Players
          </span>
          <span className="squad-purse" style={{ fontWeight: "bold", color: "var(--success)" }}>
            {formatCurrencyShort(team.purseRemaining + localRefund)}
          </span>
          <span
            aria-hidden="true"
            style={{
              fontSize: "0.9rem",
              color: "var(--fg1)",
              opacity: 0.78,
              marginLeft: "0.1rem",
              lineHeight: 1,
            }}
          >
            {expanded ? "▾" : "▸"}
          </span>
        </div>
      </button>

      {expanded ? (
        <div
          style={{
            padding: "0.75rem 1rem",
            borderTop: "1px solid var(--border)",
          }}
        >
          <div
            className="subtle"
            style={{
              fontSize: "0.78rem",
              marginBottom: "0.55rem",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "0.5rem",
              flexWrap: "wrap",
            }}
          >
            <span>
              <strong style={{ color: "var(--text)" }}>{team.name}</strong> ({team.shortCode})
            </span>
            {owner ? (
              <span>Owner: {owner.displayName ?? owner.email}</span>
            ) : null}
          </div>
          {visibleEntries.length === 0 ? (
            <div className="squad-empty" style={{ fontSize: "0.85rem", opacity: 0.6, fontStyle: "italic" }}>
              No players purchased yet.
            </div>
          ) : (
            <div className="squad-players" style={{ display: "flex", flexDirection: "column", gap: "0.25rem" }}>
              {visibleEntries.map((entry) => {
                const player = players.get(entry.playerId);
                return (
                  <PlayerRow
                    canRelease={canRelease}
                    card={playerCards[entry.playerId]}
                    entry={entry}
                    key={entry.id}
                    player={player ?? null}
                    roomCode={roomCode}
                    onDropped={(info) => {
                      setLocalDroppedIds((curr) =>
                        curr.includes(info.entryId) ? curr : [...curr, info.entryId],
                      );
                      setLocalRefund((curr) => curr + info.refund);
                      onPlayerDropped?.(info);
                    }}
                  />
                );
              })}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function SquadBoardView({
  teams,
  members = [],
  squads,
  players,
  playerCards,
  roomCode,
  currentUserId,
  isAdmin = false,
  scrollable = true,
  embedded = false,
  onPlayerDropped,
}: {
  teams: Team[];
  members?: RoomMember[];
  squads: SquadEntry[];
  players: Player[];
  playerCards: PlayerCards;
  roomCode: string;
  phase?: AuctionPhase;
  currentUserId: string | null;
  isAdmin?: boolean;
  scrollable?: boolean;
  embedded?: boolean;
  onPlayerDropped?: (info: DroppedPlayerInfo) => void;
}) {
  const playerById = new Map(players.map((p) => [p.id, p]));
  const memberByUserId = new Map(members.map((m) => [m.userId, m]));

  const list = (
    <div
      className={`squad-board${embedded ? " squad-board-embedded" : ""}`}
      style={scrollable || embedded ? undefined : { maxHeight: "none", overflowY: "visible" }}
    >
      {teams.map((team) => {
        const entries = squads.filter((s) => s.teamId === team.id);
        const isOwner = currentUserId !== null && team.ownerUserId === currentUserId;
        const canRelease = isAdmin || isOwner;
        const owner = team.ownerUserId ? memberByUserId.get(team.ownerUserId) ?? null : null;

        return (
          <TeamSection
            canRelease={canRelease}
            entries={entries}
            key={team.id}
            owner={owner}
            playerCards={playerCards}
            players={playerById}
            roomCode={roomCode}
            team={team}
            onPlayerDropped={onPlayerDropped}
          />
        );
      })}
    </div>
  );

  if (embedded) {
    return list;
  }

  return (
    <div className="panel squad-board-panel">
      <h2>Squads</h2>
      {list}
    </div>
  );
}

// memo: the auction screen re-renders on every timer tick.
export const SquadBoard = memo(SquadBoardView);
