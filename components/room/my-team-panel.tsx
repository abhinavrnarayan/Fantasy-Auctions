"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";

import type { Player, PlayerCards, RoomMember, SquadEntry, Team } from "@/lib/domain/types";
import { UserAvatar } from "@/components/profile/user-avatar";
import { PlayerLine } from "@/components/room/player-line";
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

async function updateTeamShortCode(roomCode: string, teamId: string, shortCode: string) {
  const response = await fetch(`/api/rooms/${roomCode}/teams/${teamId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ shortCode }),
  });
  const payload = (await response.json().catch(() => ({}))) as { error?: string; shortCode?: string };

  if (!response.ok) {
    throw new Error(payload.error ?? "Could not update team acronym.");
  }

  return payload.shortCode ?? shortCode;
}

export function MyTeamPanel({
  isAdmin,
  owner,
  phase = "WAITING",
  playerCards,
  players,
  roomCode,
  squads,
  team,
}: {
  isAdmin: boolean;
  owner?: RoomMember | null;
  phase?: string;
  playerCards: PlayerCards;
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
  const [editingAcronym, setEditingAcronym] = useState(false);
  const [acronymDraft, setAcronymDraft] = useState(team?.shortCode ?? "");
  const [optimisticShortCode, setOptimisticShortCode] = useState<string | null>(null);
  const [acronymPending, setAcronymPending] = useState(false);
  const [acronymMessage, setAcronymMessage] = useState<{ kind: "success" | "warning"; text: string } | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Reset optimistic overlays whenever server snapshot refreshes
  useEffect(() => {
    setDroppedIds([]);
    setOptimisticRefund(0);
  }, [squads, team?.purseRemaining, team?.squadLimit]);

  useEffect(() => {
    setAcronymDraft(team?.shortCode ?? "");
    setOptimisticShortCode(null);
  }, [team?.shortCode]);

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

  async function handleSaveAcronym() {
    if (!team) return;
    const cleaned = acronymDraft.trim().toUpperCase();
    setAcronymPending(true);
    setAcronymMessage(null);

    try {
      const nextCode = await updateTeamShortCode(roomCode, team.id, cleaned);
      setOptimisticShortCode(nextCode);
      setAcronymDraft(nextCode);
      setEditingAcronym(false);
      setAcronymMessage({ kind: "success", text: `Acronym updated to ${nextCode}.` });
      router.refresh();
    } catch (saveError) {
      setAcronymMessage({ kind: "warning", text: toErrorMessage(saveError) });
    } finally {
      setAcronymPending(false);
    }
  }

  if (!team) {
    return null;
  }

  const displayPurse = team.purseRemaining + optimisticRefund;
  const displayShortCode = optimisticShortCode ?? team.shortCode;
  const isLive = phase === "LIVE";

  return (
    <>
      <div
        className="room-card"
        style={
          isAdmin
            ? {
                marginTop: "0.5rem",
                borderColor: "rgba(56, 189, 248, 0.34)",
                display: "grid",
                gap: "0.75rem",
              }
            : { marginTop: "0.5rem", display: "grid", gap: "0.75rem" }
        }
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "0.75rem",
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", minWidth: 0 }}>
            <UserAvatar
              avatarUrl={owner?.avatarUrl}
              name={owner?.displayName ?? owner?.email ?? team.name}
              roleLabel={isAdmin ? "Admin + Owner" : "Owner"}
              size={38}
              teamName={team.name}
              teamShortCode={displayShortCode}
              userId={owner?.userId ?? team.ownerUserId}
            />
            <div style={{ minWidth: 0 }}>
              <strong>{team.name}</strong>
              <div className="subtle mono">
                {displayShortCode}
                {owner?.displayName ? ` · ${owner.displayName}` : ""}
              </div>
            </div>
          </div>

          <button
            className="button ghost"
            disabled={isLive || acronymPending}
            onClick={() => {
              setAcronymMessage(null);
              setAcronymDraft(displayShortCode);
              setEditingAcronym((curr) => !curr);
            }}
            style={{ minHeight: "32px", padding: "0.3rem 0.7rem", fontSize: "0.78rem" }}
            title={isLive ? "Pause the auction before changing acronym" : "Change team acronym"}
            type="button"
          >
            {editingAcronym ? "Close" : "Change acronym"}
          </button>
        </div>

        <div className="pill-row">
          <span className="pill highlight">{formatCurrencyShort(displayPurse)}</span>
          <span className="pill">
            Squad: {teamEntries.length} / {team.squadLimit}
          </span>
        </div>

        {editingAcronym ? (
          <div
            style={{
              padding: "0.75rem",
              borderRadius: "10px",
              background: "var(--surface-inset)",
              border: "1px solid var(--border)",
              display: "grid",
              gap: "0.5rem",
            }}
          >
            <div style={{ fontSize: "0.82rem", fontWeight: 600 }}>
              Team acronym <span className="subtle">(2–6 letters or numbers)</span>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: "0.5rem" }}>
              <input
                aria-label="Team acronym"
                className="input mono"
                disabled={acronymPending || isLive}
                maxLength={6}
                onChange={(event) =>
                  setAcronymDraft(event.target.value.replace(/[^A-Za-z0-9]/g, "").toUpperCase())
                }
                placeholder="CSK"
                type="text"
                value={acronymDraft}
              />
              <button
                className="button secondary"
                disabled={acronymPending || isLive || acronymDraft.trim().length < 2}
                onClick={() => void handleSaveAcronym()}
                type="button"
              >
                {acronymPending ? "Saving..." : "Save"}
              </button>
            </div>
            {isLive ? (
              <div className="subtle" style={{ fontSize: "0.76rem" }}>
                Pause the auction first to update your acronym.
              </div>
            ) : null}
          </div>
        ) : null}

        {acronymMessage ? (
          <div className={`notice ${acronymMessage.kind}`} style={{ fontSize: "0.82rem" }}>
            {acronymMessage.text}
          </div>
        ) : null}

        <details style={{ borderTop: "1px solid var(--border)", paddingTop: "0.7rem" }}>
          <summary
            style={{
              outline: "none",
              cursor: "pointer",
              fontSize: "0.84rem",
              fontWeight: 600,
              color: "var(--fg2)",
            }}
          >
            View squad ({teamEntries.length})
          </summary>
          <div
            style={{
              marginTop: "0.75rem",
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
                  <PlayerLine
                    card={playerCards[entry.playerId]}
                    name={player?.name ?? "Unknown player"}
                    role={player?.role ?? ""}
                    size={42}
                  />
                  {entry.isRetained ? <span className="pill highlight" style={{ fontSize: "0.68rem", padding: "0.1rem 0.45rem" }}>Retained</span> : null}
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
      </div>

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
