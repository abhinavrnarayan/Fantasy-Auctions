"use client";

import type React from "react";
import { useMemo, useRef, useState } from "react";

import { RoomExcelImport } from "@/components/room/room-excel";
import type { Player, SquadEntry, Team } from "@/lib/domain/types";
import { formatCurrencyShort, toErrorMessage } from "@/lib/utils";

/** One retained player in the working list. Price is in rupees. */
interface Pick {
  playerId: string;
  price: number;
}

const STEP = 5_000_000; // 0.5 Cr

/** What is being dragged: a player, and the team he is on (null = still in the pool). */
interface Drag {
  playerId: string;
  from: string | null;
}

/** The drop target under a point: a team id, "pool", or null. Used by the touch drag. */
function dropTargetAt(x: number, y: number): string | null {
  const el = typeof document.elementFromPoint === "function" ? document.elementFromPoint(x, y) : null;
  return el?.closest("[data-drop]")?.getAttribute("data-drop") ?? null;
}
const ROLES = ["All", "BAT", "BOWL", "AR", "WK"];

/**
 * Retained players of a re-auction room (admin, before the auction starts).
 * Pick with "Add", drag a player onto a team, or import an Excel file. All of them end in
 * one save that replaces every earlier retention (PUT /retentions).
 */
export function RetentionPanel({
  roomCode,
  limit,
  teams,
  players,
  squads,
}: {
  roomCode: string;
  limit: number;
  teams: Team[];
  players: Player[];
  squads: SquadEntry[];
}) {
  const saved = useMemo(() => squads.filter((s) => s.isRetained), [squads]);
  // Purse before any retention: what is left plus what the saved retentions took.
  const purseFree = useMemo(
    () =>
      new Map(
        teams.map((t) => [
          t.id,
          t.purseRemaining + saved.filter((s) => s.teamId === t.id).reduce((sum, s) => sum + s.purchasePrice, 0),
        ]),
      ),
    [teams, saved],
  );
  const lots = useMemo(
    () => new Map(players.filter((p) => p.status === "AVAILABLE" || saved.some((s) => s.playerId === p.id)).map((p) => [p.id, p])),
    [players, saved],
  );

  const [ret, setRet] = useState<Record<string, Pick[]>>(() =>
    Object.fromEntries(teams.map((t) => [t.id, saved.filter((s) => s.teamId === t.id).map((s) => ({ playerId: s.playerId, price: s.purchasePrice }))])),
  );
  const [tab, setTab] = useState<"pick" | "excel">("pick");
  const [selected, setSelected] = useState(teams[0]?.id ?? "");
  const [query, setQuery] = useState("");
  const [role, setRole] = useState("All");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Mouse drag uses the browser's own drag and drop. Phones do not support that, so a
  // touch drag starts on the handle (⠿) and follows the finger with pointer events.
  const dragged = useRef<Drag | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [ghost, setGhost] = useState<{ name: string; x: number; y: number } | null>(null);

  const taken = new Set(Object.values(ret).flatMap((list) => list.map((x) => x.playerId)));
  const pool = [...lots.values()]
    .filter((p) => !taken.has(p.id))
    .filter((p) => role === "All" || p.role === role)
    .filter((p) => !query || p.name.toLowerCase().includes(query.toLowerCase()));
  const total = taken.size;
  const overPurse = teams.some((t) => (ret[t.id] ?? []).reduce((s, x) => s + x.price, 0) > (purseFree.get(t.id) ?? 0));

  function addTo(teamId: string, playerId: string | null) {
    setMessage(null);
    setError(null);
    if (!playerId || !teamId || taken.has(playerId)) return;
    const team = teams.find((t) => t.id === teamId);
    if ((ret[teamId] ?? []).length >= limit) {
      setError(`${team?.name ?? "This team"} already has ${limit} retained players, the most this room allows.`);
      return;
    }
    const lot = lots.get(playerId);
    if (!lot) return;
    setRet((cur) => ({ ...cur, [teamId]: [...(cur[teamId] ?? []), { playerId, price: lot.basePrice }] }));
    setSelected(teamId);
  }

  /** Move a retained player to another team; he keeps his price. */
  function moveTo(from: string, to: string, playerId: string) {
    setMessage(null);
    setError(null);
    const team = teams.find((t) => t.id === to);
    if ((ret[to] ?? []).length >= limit) {
      setError(`${team?.name ?? "This team"} already has ${limit} retained players, the most this room allows.`);
      return;
    }
    const pick = (ret[from] ?? []).find((p) => p.playerId === playerId);
    if (!pick) return;
    setRet((cur) => ({
      ...cur,
      [from]: (cur[from] ?? []).filter((p) => p.playerId !== playerId),
      [to]: [...(cur[to] ?? []), pick],
    }));
    setSelected(to);
  }

  /** One drop for every case: pool → team (add), team → team (move), team → pool (remove). */
  function dropOn(target: string | null) {
    const drag = dragged.current;
    dragged.current = null;
    setOver(null);
    if (!drag || !target) return;
    if (target === "pool") {
      if (drag.from) change(drag.from, drag.playerId, () => null);
    } else if (drag.from === null) {
      addTo(target, drag.playerId);
    } else if (drag.from !== target) {
      moveTo(drag.from, target, drag.playerId);
    }
  }

  /** Props for something that can be dragged: the whole row with a mouse, the handle by touch. */
  const dragRow = (drag: Drag) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      dragged.current = drag;
      e.dataTransfer?.setData("text/plain", drag.playerId);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    },
    onDragEnd: () => setOver(null),
  });
  const dragHandle = (drag: Drag, name: string) => ({
    "aria-hidden": true,
    onPointerDown: (e: React.PointerEvent<HTMLSpanElement>) => {
      if (e.pointerType === "mouse") return;
      e.preventDefault();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      dragged.current = drag;
      setGhost({ name, x: e.clientX, y: e.clientY });
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (!dragged.current || e.pointerType === "mouse") return;
      setGhost((g) => (g ? { ...g, x: e.clientX, y: e.clientY } : g));
      setOver(asTarget(dropTargetAt(e.clientX, e.clientY)));
    },
    onPointerUp: (e: React.PointerEvent) => {
      if (e.pointerType === "mouse") return;
      setGhost(null);
      dropOn(dropTargetAt(e.clientX, e.clientY));
    },
    onPointerCancel: () => {
      dragged.current = null;
      setGhost(null);
      setOver(null);
    },
    style: { cursor: "grab", touchAction: "none" as const, padding: "0.5rem 0.25rem", color: "var(--muted, #a9aebb)", userSelect: "none" as const, fontSize: "1.1rem", lineHeight: 1 },
  });
  /**
   * Only a place where a drop does something lights up: the pool for a player who is on a team,
   * and any team but his own (a drop there does nothing).
   */
  const asTarget = (target: string | null) => {
    const from = dragged.current?.from ?? null;
    if (target === "pool") return from ? target : null;
    return target === from ? null : target;
  };
  /** Props for a drop target ("pool" or a team id). */
  const dropZone = (target: string) => ({
    "data-drop": target,
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      const next = asTarget(target);
      if (over !== next) setOver(next);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === target ? null : o));
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      if (!dragged.current) {
        // A drag from another tab or window: only a pool player id is accepted.
        const id = e.dataTransfer?.getData("text/plain");
        if (id && lots.has(id) && !taken.has(id)) dragged.current = { playerId: id, from: null };
      }
      dropOn(target);
    },
  });
  const overStyle = (target: string) =>
    over === target ? { outline: "2px dashed var(--primary-strong, #f5b841)", outlineOffset: 2, background: "rgba(245, 184, 65, 0.08)" } : {};

  function change(teamId: string, playerId: string, next: (p: Pick) => Pick | null) {
    setMessage(null);
    setRet((cur) => ({
      ...cur,
      [teamId]: (cur[teamId] ?? []).flatMap((p) => (p.playerId === playerId ? (next(p) ? [next(p)!] : []) : [p])),
    }));
  }

  async function save(list: Array<{ playerId: string; teamId: string; price: number }>) {
    setPending(true);
    setMessage(null);
    setError(null);
    try {
      const res = await fetch(`/api/rooms/${roomCode}/retentions`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ retentions: list }),
      });
      const payload = (await res.json()) as { retained?: number; error?: string };
      if (!res.ok) throw new Error(payload.error ?? "The retained players could not be saved.");
      setMessage(`Saved ${payload.retained} retained players. The rest of the pool stays in the auction.`);
      setTimeout(() => window.location.reload(), 800);
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setPending(false);
    }
  }

  const tabStyle = (on: boolean) => ({
    padding: "0.7rem 1.1rem",
    background: "transparent",
    border: 0,
    borderBottom: `3px solid ${on ? "var(--primary-strong, #f5b841)" : "transparent"}`,
    color: on ? "var(--text)" : "var(--muted, #a9aebb)",
    fontWeight: on ? 700 : 500,
    cursor: "pointer",
  });

  return (
    <div className="form-grid" data-testid="retention-panel">
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.75rem", justifyContent: "space-between" }}>
        <div className="subtle" style={{ fontSize: "0.9rem" }}>
          {total} retained, most {limit} per team
        </div>
        {tab === "pick" ? (
          <button
            className="button"
            disabled={pending || overPurse}
            onClick={() => void save(teams.flatMap((t) => (ret[t.id] ?? []).map((p) => ({ playerId: p.playerId, teamId: t.id, price: p.price }))))}
            type="button"
          >
            {pending ? "Saving…" : "Save retained players"}
          </button>
        ) : null}
      </div>

      <div role="tablist" style={{ display: "flex", gap: "0.4rem", borderBottom: "1px solid var(--border)" }}>
        <button aria-selected={tab === "pick"} onClick={() => setTab("pick")} role="tab" style={tabStyle(tab === "pick")} type="button">
          Pick or drag
        </button>
        <button aria-selected={tab === "excel"} onClick={() => setTab("excel")} role="tab" style={tabStyle(tab === "excel")} type="button">
          Import from Excel
        </button>
      </div>

      {message ? <div className="notice success">{message}</div> : null}
      {error ? <div className="notice warning">{error}</div> : null}

      {tab === "pick" ? (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "1rem", alignItems: "flex-start" }}>
          <div className="room-card" style={{ display: "grid", gap: "0.6rem", flex: "1 1 280px", maxWidth: 400 }}>
            <strong>
              Player pool <span className="subtle">({pool.length} left)</span>
            </strong>
            <label className="sr-only" htmlFor="retention-search" style={{ position: "absolute", left: "-9999px" }}>
              Search players
            </label>
            <input className="input" id="retention-search" onChange={(e) => setQuery(e.target.value)} placeholder="Search by name" value={query} />
            <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
              {ROLES.map((r) => (
                <button aria-pressed={role === r} className={role === r ? "button" : "button ghost"} key={r} onClick={() => setRole(r)} style={{ minHeight: 40, padding: "0 0.8rem" }} type="button">
                  {r}
                </button>
              ))}
            </div>
            <div className="subtle" style={{ fontSize: "0.82rem" }}>
              Drag a player onto a team, or press Add to put him on the team marked <strong>Adding to</strong>. Drag a retained
              player to another team to move him, or back here to take him off. On a phone, drag by the ⠿ handle.
            </div>
            <div
              {...dropZone("pool")}
              data-testid="retention-pool"
              style={{ display: "grid", gap: "0.4rem", maxHeight: 420, overflow: "auto", borderRadius: 10, ...overStyle("pool") }}
            >
              {over === "pool" ? (
                <div className="subtle" style={{ textAlign: "center", fontSize: "0.82rem", padding: "0.4rem" }}>
                  Drop here to take him off the team
                </div>
              ) : null}
              {pool.slice(0, 80).map((p) => (
                <div
                  {...dragRow({ playerId: p.id, from: null })}
                  key={p.id}
                  style={{ display: "flex", alignItems: "center", gap: "0.5rem", padding: "0.3rem 0.6rem 0.3rem 0.3rem", border: "1px solid var(--border)", borderRadius: 10, cursor: "grab" }}
                >
                  <span {...dragHandle({ playerId: p.id, from: null }, p.name)}>⠿</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600 }}>{p.name}</div>
                    <div className="subtle" style={{ fontSize: "0.78rem" }}>
                      {p.role} · base {formatCurrencyShort(p.basePrice)}
                    </div>
                  </div>
                  <button aria-label={`Add ${p.name}`} className="button ghost" onClick={() => addTo(selected, p.id)} style={{ minHeight: 44, minWidth: 60 }} type="button">
                    Add
                  </button>
                </div>
              ))}
              {pool.length > 80 ? <div className="subtle" style={{ fontSize: "0.8rem" }}>Showing 80 of {pool.length}. Search to narrow the list.</div> : null}
            </div>
          </div>

          <div style={{ display: "grid", gap: "0.8rem", flex: "3 1 520px", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 280px), 1fr))" }}>
            {teams.map((t) => {
              const list = ret[t.id] ?? [];
              const spent = list.reduce((s, x) => s + x.price, 0);
              const free = purseFree.get(t.id) ?? 0;
              const left = free - spent;
              return (
                <div
                  className="room-card"
                  data-testid={`retention-team-${t.shortCode}`}
                  key={t.id}
                  {...dropZone(t.id)}
                  style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: "0.6rem", minWidth: 0, borderWidth: 2, borderColor: selected === t.id ? "var(--primary-strong, #f5b841)" : undefined, ...overStyle(t.id) }}
                >
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.6rem" }}>
                    <span className="pill highlight">{t.shortCode}</span>
                    <div style={{ flex: "1 1 120px", minWidth: 0 }}>
                      <strong style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.name}</strong>
                      <div className="subtle" style={{ fontSize: "0.78rem" }}>
                        {list.length} of {limit} retained
                      </div>
                    </div>
                    <button aria-pressed={selected === t.id} className={selected === t.id ? "button" : "button ghost"} onClick={() => setSelected(t.id)} style={{ minHeight: 44 }} type="button">
                      {selected === t.id ? "Adding to" : "Add here"}
                    </button>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "0.3rem", justifyContent: "space-between", fontSize: "0.82rem" }}>
                    <span className="subtle">Purse left</span>
                    <strong style={{ color: left < 0 ? "#f08a8a" : undefined }}>
                      {left < 0 ? `-${formatCurrencyShort(-left)}` : formatCurrencyShort(left)} of {formatCurrencyShort(free)}
                    </strong>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: "0.4rem", minHeight: 56 }}>
                    {list.map((x) => (
                      <div
                        {...dragRow({ playerId: x.playerId, from: t.id })}
                        data-testid={`retained-${x.playerId}`}
                        key={x.playerId}
                        style={{ display: "flex", alignItems: "center", gap: "0.4rem", padding: "0.15rem 0.5rem 0.15rem 0.2rem", border: "1px solid var(--border)", borderRadius: 10, cursor: "grab" }}
                      >
                        <span {...dragHandle({ playerId: x.playerId, from: t.id }, lots.get(x.playerId)?.name ?? "Player")}>⠿</span>
                        <div style={{ flex: 1, minWidth: 0, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={lots.get(x.playerId)?.name}>{lots.get(x.playerId)?.name ?? "Unknown player"}</div>
                        <button aria-label="Lower price" className="button ghost" onClick={() => change(t.id, x.playerId, (p) => ({ ...p, price: Math.max(0, p.price - STEP) }))} style={{ minHeight: 36, minWidth: 36, padding: 0 }} type="button">
                          −
                        </button>
                        <span style={{ minWidth: 58, textAlign: "center", fontWeight: 700, whiteSpace: "nowrap" }}>{formatCurrencyShort(x.price)}</span>
                        <button aria-label="Raise price" className="button ghost" onClick={() => change(t.id, x.playerId, (p) => ({ ...p, price: p.price + STEP }))} style={{ minHeight: 36, minWidth: 36, padding: 0 }} type="button">
                          +
                        </button>
                        <button aria-label="Remove from retained" className="button ghost" onClick={() => change(t.id, x.playerId, () => null)} style={{ minHeight: 36, minWidth: 36, padding: 0 }} type="button">
                          ×
                        </button>
                      </div>
                    ))}
                    {list.length === 0 ? (
                      <div className="subtle" style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: 52, border: "2px dashed var(--border)", borderRadius: 10, fontSize: "0.82rem" }}>
                        Drop a player here
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <RoomExcelImport mode="retention" roomCode={roomCode} />
      )}

      {ghost ? (
        <div
          data-testid="retention-drag-ghost"
          style={{ position: "fixed", left: ghost.x + 12, top: ghost.y + 12, zIndex: 1000, pointerEvents: "none", padding: "0.4rem 0.7rem", borderRadius: 10, background: "var(--surface-popover, #171b23)", border: "1px solid var(--primary-strong, #f5b841)", fontWeight: 600 }}
        >
          {ghost.name}
        </div>
      ) : null}

      <div className="notice" style={{ fontSize: "0.88rem" }}>
        <strong>On save.</strong> Retained players move onto their team at the price shown, the price comes off the purse, and they are marked
        Retained. The rest of the pool stays in the auction. You can change this until the auction starts.
      </div>
    </div>
  );
}
