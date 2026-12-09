"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";

import type { Player, SquadEntry, Team } from "@/lib/domain/types";
import { formatCurrencyShort, toErrorMessage } from "@/lib/utils";

async function releasePlayer(roomCode: string, entryId: string) {
  const response = await fetch(`/api/rooms/${roomCode}/squad/${entryId}`, {
    method: "DELETE",
  });
  const payload = (await response.json().catch(() => ({}))) as { error?: string };

  if (!response.ok) {
    throw new Error(payload.error ?? "Could not drop the player.");
  }
}

export function MyTeamPanel({
  isAdmin,
  players,
  roomCode,
  squads,
  team,
}: {
  isAdmin: boolean;
  players: Player[];
  roomCode: string;
  squads: SquadEntry[];
  team: Team | null;
}) {
  const router = useRouter();
  const [mounted, setMounted] = useState(false);
  const [confirmEntryId, setConfirmEntryId] = useState<string | null>(null);
  const [pendingEntryId, setPendingEntryId] = useState<string | null>(null);
  const [droppedIds, setDroppedIds] = useState<string[]>([]);
  const [optimisticRefund, setOptimisticRefund] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Reset optimistic overlays whenever server snapshot refreshes
  useEffect(() => {
    setDroppedIds([]);
    setOptimisticRefund(0);
  }, [squads, team?.purseRemaining, team?.squadLimit]);

  useEffect(() => {
    if (!confirmEntryId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !pendingEntryId) {
        setConfirmEntryId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmEntryId, pendingEntryId]);

  const teamEntries = useMemo(
    () =>
      team
        ? squads.filter(
            (entry) => entry.teamId === team.id && !droppedIds.includes(entry.id),
          )
        : [],
    [droppedIds, squads, team],
  );

  const selectedEntry = teamEntries.find((entry) => entry.id === confirmEntryId) ?? null;
  const selectedPlayer =
    players.find((player) => player.id === selectedEntry?.playerId) ?? null;

  async function handleConfirmDrop() {
    if (!selectedEntry) return;

    const entryId = selectedEntry.id;
    const refund = selectedEntry.purchasePrice;
    setPendingEntryId(entryId);
    setError(null);

    try {
      await releasePlayer(roomCode, entryId);
      setDroppedIds((curr) => (curr.includes(entryId) ? curr : [...curr, entryId]));
      setOptimisticRefund((curr) => curr + refund);
      setConfirmEntryId(null);
      router.refresh();
    } catch (releaseError) {
      setError(toErrorMessage(releaseError));
    } finally {
      setPendingEntryId(null);
    }
  }

  if (!team) {
    return null;
  }

  const displayPurse = team.purseRemaining + optimisticRefund;

  return (
    <>
      <details
        className="room-card"
        style={
          isAdmin
            ? {
                marginTop: "0.5rem",
                cursor: "pointer",
                borderColor: "rgba(212,115,72,0.34)",
              }
            : { marginTop: "0.5rem", cursor: "pointer" }
        }
      >
        <summary
          style={{
            outline: "none",
            listStyle: "none",
            display: "block",
            cursor: "pointer",
          }}
        >
          <strong>{team.name}</strong>
          <div className="subtle mono">{team.shortCode}</div>
          <div className="pill-row" style={{ marginTop: "0.5rem" }}>
            <span className="pill highlight">{formatCurrencyShort(displayPurse)}</span>
            <span className="pill">
              Squad: {teamEntries.length} / {team.squadLimit}
            </span>
          </div>
        </summary>
        <div
          style={{
            marginTop: "1rem",
            paddingTop: "1rem",
            borderTop: "1px solid var(--border)",
            display: "grid",
            gap: "0.65rem",
          }}
        >
          {teamEntries.length === 0 ? (
            <div className="subtle" style={{ fontSize: "0.9rem" }}>
              No players bought yet.
            </div>
          ) : (
            teamEntries.map((entry) => {
              const player = players.find((item) => item.id === entry.playerId);

              return (
                <div
                  key={entry.id}
                  className="my-team-player-row"
                  style={{
                    display: "grid",
                    gridTemplateColumns: "1fr auto auto",
                    gap: "0.75rem",
                    alignItems: "center",
                    padding: "0.7rem 0.85rem",
                    borderRadius: "10px",
                    background: "var(--surface-inset)",
                    border: "1px solid var(--border)",
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: "0.95rem", fontWeight: 600 }}>
                      {player?.name ?? "Unknown player"}
                    </div>
                    <div className="subtle" style={{ fontSize: "0.82rem" }}>
                      {player?.role ?? "Player"}
                    </div>
                  </div>
                  <strong
                    style={{
                      color: isAdmin ? "var(--primary-strong)" : "var(--text)",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {formatCurrencyShort(entry.purchasePrice)}
                  </strong>
                  <button
                    className="button ghost"
                    disabled={pendingEntryId === entry.id}
                    onClick={() => {
                      setError(null);
                      setConfirmEntryId(entry.id);
                    }}
                    style={{
                      minHeight: "36px",
                      padding: "0.4rem 0.8rem",
                      color: "var(--danger-ink)",
                      borderColor: "rgba(201, 107, 99, 0.35)",
                    }}
                    type="button"
                  >
                    {pendingEntryId === entry.id ? "Dropping..." : "Drop player"}
                  </button>
                </div>
              );
            })
          )}
          {error && !confirmEntryId ? <div className="notice warning">{error}</div> : null}
        </div>
      </details>

      {mounted && selectedEntry
        ? createPortal(
            <div
              className="app-modal-backdrop"
              onClick={() => {
                if (!pendingEntryId) setConfirmEntryId(null);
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
                  Remove{" "}
                  <strong style={{ color: "var(--text)" }}>
                    {selectedPlayer?.name ?? "this player"}
                  </strong>{" "}
                  from <strong style={{ color: "var(--text)" }}>{team.name}</strong> and return{" "}
                  <strong style={{ color: "var(--text)" }}>
                    {formatCurrencyShort(selectedEntry.purchasePrice)}
                  </strong>{" "}
                  back to the purse?
                </p>
                {error ? <div className="notice warning">{error}</div> : null}
                <div className="app-modal-actions">
                  <button
                    className="button ghost"
                    disabled={pendingEntryId === selectedEntry.id}
                    type="button"
                    onClick={() => setConfirmEntryId(null)}
                  >
                    Cancel
                  </button>
                  <button
                    className="button danger"
                    disabled={pendingEntryId === selectedEntry.id}
                    type="button"
                    onClick={() => void handleConfirmDrop()}
                  >
                    {pendingEntryId === selectedEntry.id ? "Dropping..." : "Confirm drop"}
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
