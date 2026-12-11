"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { toErrorMessage } from "@/lib/utils";

export function LoadDefaultPlayersPanel({
  roomCode,
  existingPlayerCount,
  poolCount,
}: {
  roomCode: string;
  existingPlayerCount: number;
  poolCount: number;
}) {
  const router = useRouter();
  const [importPending, setImportPending] = useState(false);
  const [resetPending, setResetPending] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const hasPlayers = existingPlayerCount > 0;
  const anyPending = importPending || resetPending;

  async function handleImportDefaultPool() {
    if (anyPending || hasPlayers) return;
    setImportPending(true);
    setMessage(null);
    setError(null);

    try {
      const res = await fetch(`/api/rooms/${roomCode}/players/default`, {
        method: "POST",
      });
      const payload = (await res.json()) as {
        imported?: number;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(payload.error ?? "Failed to load the player pool.");
      }

      const count = payload.imported ?? poolCount;
      setMessage(`Imported ${count} players into this room.`);
      router.refresh();
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setImportPending(false);
    }
  }

  async function handleResetRoom() {
    if (anyPending) return;
    setResetPending(true);
    setMessage(null);
    setError(null);

    try {
      const res = await fetch(`/api/rooms/${roomCode}/reset`, {
        method: "POST",
      });
      const payload = (await res.json()) as {
        ok?: boolean;
        error?: string;
      };
      if (!res.ok || !payload.ok) {
        throw new Error(payload.error ?? "Failed to reset room.");
      }

      setResetConfirmOpen(false);
      setMessage("Room reset. Auction is back to Waiting and you can load or upload players again.");
      router.refresh();
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setResetPending(false);
    }
  }

  return (
    <section className="panel" style={{ marginTop: "1rem" }}>
      <div className="eyebrow">Built-in player pool &amp; reset</div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "1rem",
          flexWrap: "wrap",
          marginTop: "0.3rem",
        }}
      >
        <div style={{ flex: 1, minWidth: "240px" }}>
          <h2 style={{ margin: "0 0 0.35rem" }}>Import {poolCount} players</h2>
          <p className="subtle" style={{ margin: 0, fontSize: "0.86rem" }}>
            Load all {poolCount} pre-indexed players (base prices, photos, and IPL/SMAT/T20I stats) without adding any teams — members create their own teams. Use Reset room to clear the auction and uploaded players.
          </p>
        </div>

        <div style={{ display: "flex", gap: "0.55rem", flexWrap: "wrap" }}>
          <button
            className="button secondary"
            disabled={anyPending || hasPlayers}
            onClick={() => void handleImportDefaultPool()}
            type="button"
          >
            {importPending
              ? `Importing ${poolCount} players…`
              : hasPlayers
                ? `${existingPlayerCount} players loaded`
                : `Import ${poolCount} players`}
          </button>

          <button
            className="button danger"
            disabled={anyPending}
            onClick={() => {
              setError(null);
              setResetConfirmOpen(true);
            }}
            type="button"
          >
            {resetPending ? "Resetting…" : "Reset room"}
          </button>
        </div>
      </div>

      {hasPlayers && !message ? (
        <div className="notice" style={{ marginTop: "0.75rem" }}>
          This room already has {existingPlayerCount} player{existingPlayerCount === 1 ? "" : "s"}. Reset the room to clear and reload players.
        </div>
      ) : null}
      {message ? (
        <div className="notice success" style={{ marginTop: "0.75rem" }}>
          {message}
        </div>
      ) : null}
      {error && !resetConfirmOpen ? (
        <div className="notice warning" style={{ marginTop: "0.75rem" }}>
          {error}
        </div>
      ) : null}

      {resetConfirmOpen ? (
        <div className="app-modal-backdrop" onClick={() => !resetPending && setResetConfirmOpen(false)}>
          <div
            aria-modal="true"
            className="app-modal"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
          >
            <div className="app-modal-head">
              <h3 style={{ margin: 0 }}>Reset room</h3>
            </div>
            <p className="subtle" style={{ margin: 0, lineHeight: 1.6 }}>
              This will reset the auction back to Waiting (Round 1), remove all uploaded players, bids, squads, and trades, and restore every team&apos;s starting purse so you can load or upload players again. Joined members and their teams stay in the room.
            </p>
            {error ? (
              <div className="notice warning" style={{ margin: 0 }}>
                {error}
              </div>
            ) : null}
            <div className="app-modal-actions">
              <button
                className="button ghost"
                disabled={resetPending}
                onClick={() => setResetConfirmOpen(false)}
                type="button"
              >
                Cancel
              </button>
              <button
                className="button danger"
                disabled={resetPending}
                onClick={() => void handleResetRoom()}
                type="button"
              >
                {resetPending ? "Resetting…" : "Confirm reset"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
