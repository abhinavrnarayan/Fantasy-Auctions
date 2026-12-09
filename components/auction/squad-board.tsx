"use client";

import { memo, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";

import type { AuctionPhase, Player, SquadEntry, Team } from "@/lib/domain/types";
import { formatCurrencyShort } from "@/lib/utils";

export interface DroppedPlayerInfo {
  entryId: string;
  playerId: string;
  teamId: string;
  refund: number;
}

async function renameTeam(
  roomCode: string,
  teamId: string,
  name: string,
): Promise<string | null> {
  const res = await fetch(`/api/rooms/${roomCode}/teams/${teamId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const payload = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) return payload.error ?? "Rename failed.";
  return null;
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
  canRelease,
  roomCode,
  onDropped,
}: {
  entry: SquadEntry;
  player: Player | null;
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
        <span className="squad-player-name">{player?.name ?? "Unknown"}</span>
        <span className="squad-player-role">{player?.role ?? ""}</span>
        <span className="squad-player-price">{formatCurrencyShort(entry.purchasePrice)}</span>
        {canRelease ? (
          <button
            className="squad-edit-btn"
            disabled={pending}
            onClick={() => {
              setError(null);
              setConfirmOpen(true);
            }}
            style={{ color: "var(--danger-ink)", opacity: 0.9 }}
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
  entries,
  players,
  canRename,
  canRelease,
  roomCode,
  phase,
  onPlayerDropped,
}: {
  team: Team;
  entries: SquadEntry[];
  players: Map<string, Player>;
  canRename: boolean;
  canRelease: boolean;
  roomCode: string;
  phase: AuctionPhase;
  onPlayerDropped?: (info: DroppedPlayerInfo) => void;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [nameInput, setNameInput] = useState(team.name);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [localDroppedIds, setLocalDroppedIds] = useState<string[]>([]);
  const [localRefund, setLocalRefund] = useState(0);
  const isLive = phase === "LIVE";

  useEffect(() => {
    setLocalDroppedIds([]);
    setLocalRefund(0);
  }, [entries, team.purseRemaining]);

  const visibleEntries = entries.filter((entry) => !localDroppedIds.includes(entry.id));

  async function handleRename() {
    if (nameInput.trim() === team.name || !nameInput.trim()) {
      setEditing(false);
      return;
    }
    setPending(true);
    const err = await renameTeam(roomCode, team.id, nameInput.trim());
    setPending(false);
    if (err) {
      setError(err);
    } else {
      setError(null);
      setEditing(false);
      router.refresh();
    }
  }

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
        className="squad-team-header"
        onClick={() => !editing && setExpanded(!expanded)}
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
        type="button"
      >
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flex: 1, minWidth: 0 }}>
          <span
            className="squad-shortcode"
            style={{
              padding: "0.2rem 0.5rem",
              background: "var(--primary)",
              color: "var(--ink-on-primary)",
              borderRadius: "4px",
              fontSize: "0.75rem",
              fontWeight: "bold",
            }}
          >
            {team.shortCode}
          </span>
          {editing ? (
            <input
              autoFocus
              className="input squad-rename-input"
              disabled={pending}
              value={nameInput}
              onClick={(e) => e.stopPropagation()}
              onBlur={() => void handleRename()}
              onChange={(e) => setNameInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleRename();
                if (e.key === "Escape") {
                  setEditing(false);
                  setNameInput(team.name);
                }
              }}
            />
          ) : (
            <span
              className="squad-team-name"
              title={team.name}
              style={{ fontWeight: 600, fontSize: "0.95rem", color: "var(--text)" }}
            >
              {team.name}
            </span>
          )}
          {canRename && !isLive && !editing ? (
            <div
              className="squad-edit-btn"
              title="Rename team"
              onClick={(e) => {
                e.stopPropagation();
                setEditing(true);
                setNameInput(team.name);
              }}
              style={{ padding: "0.2rem 0.5rem", cursor: "pointer", fontSize: "0.8rem", opacity: 0.7 }}
            >
              Edit
            </div>
          ) : null}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", flexShrink: 0 }}>
          <span className="subtle" style={{ fontSize: "0.8rem", color: "var(--muted)" }}>
            {visibleEntries.length}/{team.squadLimit} Players
          </span>
          <span className="squad-purse" style={{ fontWeight: "bold", color: "var(--success)" }}>
            {formatCurrencyShort(team.purseRemaining + localRefund)}
          </span>
          <span
            style={{
              fontSize: "0.8rem",
              opacity: 0.5,
              marginLeft: "0.2rem",
              transform: expanded ? "rotate(180deg)" : "rotate(0deg)",
              transition: "transform 0.2s",
            }}
          >
            ▾
          </span>
        </div>
      </button>

      {error ? (
        <div style={{ padding: "0.25rem 1rem", fontSize: "0.78rem", color: "var(--danger-ink)" }}>
          {error}
        </div>
      ) : null}

      {expanded ? (
        <div
          style={{
            padding: "0.75rem 1rem",
            borderTop: "1px solid var(--border)",
          }}
        >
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
  squads,
  players,
  roomCode,
  phase,
  currentUserId,
  isAdmin = false,
  scrollable = true,
  onPlayerDropped,
}: {
  teams: Team[];
  squads: SquadEntry[];
  players: Player[];
  roomCode: string;
  phase: AuctionPhase;
  currentUserId: string | null;
  isAdmin?: boolean;
  scrollable?: boolean;
  onPlayerDropped?: (info: DroppedPlayerInfo) => void;
}) {
  const playerById = new Map(players.map((p) => [p.id, p]));

  return (
    <div className="panel squad-board-panel">
      <h2>Squads</h2>
      <div
        className="squad-board"
        style={scrollable ? undefined : { maxHeight: "none", overflowY: "visible" }}
      >
        {teams.map((team) => {
          const entries = squads.filter((s) => s.teamId === team.id);
          const isOwner = currentUserId !== null && team.ownerUserId === currentUserId;
          const canRename = isOwner;
          const canRelease = isAdmin || isOwner;

          return (
            <TeamSection
              canRelease={canRelease}
              canRename={canRename}
              entries={entries}
              key={team.id}
              phase={phase}
              players={playerById}
              roomCode={roomCode}
              team={team}
              onPlayerDropped={onPlayerDropped}
            />
          );
        })}
      </div>
    </div>
  );
}

// memo: the auction screen re-renders on every timer tick.
export const SquadBoard = memo(SquadBoardView);
