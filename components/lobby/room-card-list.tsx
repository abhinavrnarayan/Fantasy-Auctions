"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";

import { ActionLink } from "@/components/ui/action-link";
import { deriveRoleLabel, formatCurrency } from "@/lib/utils";

export type RoomSummary = {
  room: {
    id: string;
    name: string;
    code: string;
    purse: number;
    squadSize: number;
    timerSeconds: number;
  };
  isAdmin: boolean;
  isPlayer: boolean;
  memberCount: number;
  teamCount: number;
  auctionPhase: string | null;
};

export function RoomCardList({ rooms }: { rooms: RoomSummary[] }) {
  const router = useRouter();
  const reduced = useReducedMotion();

  const [items, setItems] = useState<RoomSummary[]>(rooms);
  const [editingRoomId, setEditingRoomId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyRoomId, setBusyRoomId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setItems(rooms);
  }, [rooms]);

  const startRename = (summary: RoomSummary) => {
    setErrorMsg(null);
    setConfirmDeleteId(null);
    setEditingRoomId(summary.room.id);
    setDraftName(summary.room.name);
  };

  const cancelRename = () => {
    setEditingRoomId(null);
    setDraftName("");
    setErrorMsg(null);
  };

  const submitRename = async (summary: RoomSummary) => {
    const trimmed = draftName.trim();
    if (trimmed.length < 3 || trimmed.length > 60) {
      setErrorMsg("Room name must be between 3 and 60 characters.");
      return;
    }

    if (trimmed === summary.room.name) {
      cancelRename();
      return;
    }

    setBusyRoomId(summary.room.id);
    setErrorMsg(null);
    try {
      const response = await fetch(`/api/rooms/${summary.room.code}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        name?: string;
        error?: string;
      };
      if (!response.ok) {
        throw new Error(data.error ?? "Failed to rename room.");
      }

      const nextName = data.name ?? trimmed;
      setItems((prev) =>
        prev.map((entry) =>
          entry.room.id === summary.room.id
            ? { ...entry, room: { ...entry.room, name: nextName } }
            : entry,
        ),
      );
      setEditingRoomId(null);
      setDraftName("");
      router.refresh();
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : "Failed to rename room.");
    } finally {
      setBusyRoomId(null);
    }
  };

  const confirmRemoveOrDelete = async (summary: RoomSummary) => {
    setBusyRoomId(summary.room.id);
    setErrorMsg(null);
    try {
      const response = await fetch(`/api/rooms/${summary.room.code}`, {
        method: "DELETE",
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) {
        throw new Error(data.error ?? "Failed to remove room.");
      }

      setItems((prev) => prev.filter((entry) => entry.room.id !== summary.room.id));
      setConfirmDeleteId(null);
      router.refresh();
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : "Failed to remove room.");
    } finally {
      setBusyRoomId(null);
    }
  };

  if (items.length === 0) {
    return (
      <div className="empty-state">
        No rooms yet. Create one above or join a room with a code.
      </div>
    );
  }

  return (
    <div className="card-list">
      {errorMsg ? <div className="notice error">{errorMsg}</div> : null}
      {items.map((summary, i) => {
        const isEditing = editingRoomId === summary.room.id;
        const isConfirmingDelete = confirmDeleteId === summary.room.id;
        const isBusy = busyRoomId === summary.room.id;

        return (
          <motion.div
            key={summary.room.id}
            initial={reduced ? undefined : { opacity: 0, y: 10 }}
            animate={reduced ? undefined : { opacity: 1, y: 0 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1], delay: i * 0.04 }}
            whileHover={
              reduced ? undefined : { y: -2, boxShadow: "0 12px 32px rgba(56, 189, 248, 0.2)" }
            }
            className="room-card"
          >
            <Link className="room-card-link" href={`/room/${summary.room.code}`}>
              <div className="header-row">
                <div>
                  <strong>{summary.room.name}</strong>
                  <div className="subtle mono">{summary.room.code}</div>
                </div>
                <div className="pill-row">
                  <span className="pill">
                    {deriveRoleLabel({ isAdmin: summary.isAdmin, isPlayer: summary.isPlayer })}
                  </span>
                  {summary.auctionPhase === "COMPLETED" ? (
                    <span
                      className="pill"
                      style={{
                        color: "var(--success-ink)",
                        borderColor: "rgba(52, 211, 153, 0.36)",
                        background: "rgba(52, 211, 153, 0.14)",
                      }}
                    >
                      Auction complete
                    </span>
                  ) : null}
                  <span className="pill highlight">{formatCurrency(summary.room.purse)}</span>
                </div>
              </div>
              <div className="stats-strip" style={{ marginTop: "0.9rem" }}>
                <div className="stat-tile">
                  <strong>{summary.memberCount}</strong>Members
                </div>
                <div className="stat-tile">
                  <strong>{summary.teamCount}</strong>Teams
                </div>
                <div className="stat-tile">
                  <strong>{summary.room.squadSize}</strong>Squad size
                </div>
                <div className="stat-tile">
                  <strong>{summary.room.timerSeconds}s</strong>Bid timer
                </div>
              </div>
            </Link>

            <div className="room-card-actions">
              {isEditing ? (
                <form
                  className="room-rename-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submitRename(summary);
                  }}
                >
                  <input
                    aria-label="New room name"
                    autoFocus
                    className="input room-rename-input"
                    disabled={isBusy}
                    maxLength={60}
                    minLength={3}
                    placeholder="Enter room name"
                    required
                    type="text"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        cancelRename();
                      }
                    }}
                  />
                  <div className="room-action-buttons">
                    <button
                      className="button secondary room-action-btn"
                      disabled={isBusy}
                      type="submit"
                    >
                      {isBusy ? "Saving..." : "Save"}
                    </button>
                    <button
                      className="button ghost room-action-btn"
                      disabled={isBusy}
                      type="button"
                      onClick={cancelRename}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : isConfirmingDelete ? (
                <div className="room-confirm-bar">
                  <span className="subtle">
                    {summary.isAdmin
                      ? `Delete "${summary.room.name}" and all its data?`
                      : `Remove "${summary.room.name}" from your lobby?`}
                  </span>
                  <div className="room-action-buttons">
                    <button
                      className="button danger room-action-btn"
                      disabled={isBusy}
                      type="button"
                      onClick={() => void confirmRemoveOrDelete(summary)}
                    >
                      {isBusy
                        ? summary.isAdmin
                          ? "Deleting..."
                          : "Removing..."
                        : summary.isAdmin
                          ? "Confirm delete"
                          : "Confirm remove"}
                    </button>
                    <button
                      className="button ghost room-action-btn"
                      disabled={isBusy}
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <ActionLink
                    className="button ghost room-action-btn"
                    href={`/room/${summary.room.code}`}
                    pendingLabel="Opening…"
                  >
                    Open room
                  </ActionLink>
                  <div className="room-action-buttons">
                    {summary.isAdmin ? (
                      <button
                        className="button ghost room-action-btn"
                        disabled={isBusy}
                        type="button"
                        onClick={() => startRename(summary)}
                      >
                        Rename
                      </button>
                    ) : null}
                    <button
                      className="button danger room-action-btn"
                      disabled={isBusy}
                      type="button"
                      onClick={() => {
                        setErrorMsg(null);
                        setEditingRoomId(null);
                        setConfirmDeleteId(summary.room.id);
                      }}
                    >
                      {summary.isAdmin ? "Delete" : "Remove"}
                    </button>
                  </div>
                </>
              )}
            </div>
          </motion.div>
        );
      })}
    </div>
  );
}
