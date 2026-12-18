"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { createPortal } from "react-dom";

import { toErrorMessage } from "@/lib/utils";

/** Room admin: start the auction over. The room is refilled from the global player pool. */
export function ResetRoomPanel({ roomCode }: { roomCode: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleReset() {
    if (pending) return;
    setPending(true);
    setMessage(null);
    setError(null);
    try {
      const res = await fetch(`/api/rooms/${roomCode}/reset`, { method: "POST" });
      const payload = (await res.json()) as { ok?: boolean; players?: number; error?: string };
      if (!res.ok || !payload.ok) throw new Error(payload.error ?? "Failed to reset room.");
      setConfirmOpen(false);
      setMessage(`Room reset. ${payload.players} players loaded from the global pool; the auction is back to Waiting.`);
      router.refresh();
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="panel" style={{ marginTop: "1rem" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: "240px" }}>
          <h2 style={{ margin: "0 0 0.35rem" }}>Reset room</h2>
          <p className="subtle" style={{ margin: 0, fontSize: "0.86rem" }}>
            Start the auction over with the latest players from the global pool. Members and their teams stay.
          </p>
        </div>
        <button
          className="button danger"
          disabled={pending}
          onClick={() => {
            setError(null);
            setConfirmOpen(true);
          }}
          type="button"
        >
          {pending ? "Resetting…" : "Reset room"}
        </button>
      </div>

      {message ? <div className="notice success" style={{ marginTop: "0.75rem" }}>{message}</div> : null}

      {/* Portal: .panel has backdrop-filter, which traps a position:fixed child inside the panel,
          under the cards drawn after it. In document.body the dialog covers the whole page. */}
      {confirmOpen ? createPortal(
        <div className="app-modal-backdrop" onClick={() => !pending && setConfirmOpen(false)}>
          <div aria-modal="true" className="app-modal" onClick={(event) => event.stopPropagation()} role="dialog">
            <div className="app-modal-head">
              <h3 style={{ margin: 0 }}>Reset room</h3>
            </div>
            <p className="subtle" style={{ margin: 0, lineHeight: 1.6 }}>
              This removes all bids, squads and trades, restores every team&apos;s starting purse, and reloads the
              players from the global pool. Joined members and their teams stay in the room.
            </p>
            {error ? <div className="notice warning" style={{ margin: 0 }}>{error}</div> : null}
            <div className="app-modal-actions">
              <button className="button ghost" disabled={pending} onClick={() => setConfirmOpen(false)} type="button">
                Cancel
              </button>
              <button className="button danger" disabled={pending} onClick={() => void handleReset()} type="button">
                {pending ? "Resetting…" : "Confirm reset"}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      ) : null}
    </section>
  );
}
