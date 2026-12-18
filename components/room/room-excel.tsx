"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { formatCurrencyShort, toErrorMessage } from "@/lib/utils";

/** What POST /api/rooms/[code]/excel answers. */
interface Plan {
  applied: boolean;
  mode: "auction" | "retention";
  teams: Array<{ sheet: string; name: string; isNew: boolean; players: number; spent: number; purseLeft: number }>;
  sales: Array<{ playerId: string }>;
  errors: Array<{ sheet: string | null; row: number | null; message: string }>;
  error?: string;
}

/**
 * Import of the room's Excel file: one sheet per team (the sheet name is the team name),
 * rows Player, Player ID, Price (Rs. Cr). The file is checked first; Import saves it.
 * The same format for a normal room and a re-auction room.
 */
export function RoomExcelImport({ roomCode, mode }: { roomCode: string; mode: "auction" | "retention" }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState<"check" | "apply" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function send(chosen: File, apply: boolean) {
    setBusy(apply ? "apply" : "check");
    setError(null);
    setDone(null);
    try {
      const form = new FormData();
      form.append("file", chosen);
      const res = await fetch(`/api/rooms/${roomCode}/excel${apply ? "?apply=1" : ""}`, { method: "POST", body: form });
      const payload = (await res.json()) as Plan;
      if (!res.ok) throw new Error(payload.error ?? "The file could not be read.");
      setPlan(payload);
      if (apply) {
        const made = payload.teams.filter((t) => t.isNew).length;
        setDone(
          `Imported ${payload.sales.length} players on ${payload.teams.length} teams${made ? ` (${made} new)` : ""}.` +
            (payload.mode === "retention" ? " They are retained; the rest of the pool stays in the auction." : ""),
        );
        setTimeout(() => window.location.reload(), 900);
      }
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  const clean = Boolean(plan && plan.errors.length === 0);
  return (
    <div className="form-grid" data-testid="room-excel-import">
      <ol className="subtle" style={{ margin: 0, paddingLeft: "1.2rem", display: "grid", gap: "0.35rem", fontSize: "0.9rem" }}>
        <li>
          <a href={`/api/rooms/${roomCode}/excel`}>Export the file</a>. It has an <span className="mono">Unsold Players</span> sheet and one
          sheet per team.
        </li>
        <li>
          Add a sheet for each team; <strong>the sheet name is the team name</strong>. A team that does not exist yet is created. On each team
          sheet, one row per player: <span className="mono">Player</span>, <span className="mono">Player ID</span>,{" "}
          <span className="mono">Price (Rs. Cr)</span> (1.5 = Rs. 1.5 Cr; blank = base price).
        </li>
        <li>
          Upload it. It is checked first; nothing is saved until you press Import.{" "}
          {mode === "retention"
            ? "In this re-auction room the players are saved as retained players, and they replace the earlier list."
            : "The file is the whole auction result: it replaces every earlier sale, and each purse = room purse minus the team's prices."}
        </li>
      </ol>
      <div className="field">
        <label htmlFor={`room-excel-${mode}`}>Filled file (.xlsx)</label>
        <input
          accept=".xlsx"
          className="input"
          disabled={busy !== null}
          id={`room-excel-${mode}`}
          onChange={(e) => {
            const chosen = e.target.files?.[0] ?? null;
            setFile(chosen);
            setPlan(null);
            if (chosen) void send(chosen, false);
          }}
          ref={inputRef}
          type="file"
        />
      </div>
      {busy === "check" ? <div className="subtle">Checking {file?.name}…</div> : null}
      {error ? <div className="notice warning">{error}</div> : null}
      {done ? <div className="notice success">{done}</div> : null}
      {plan && !done ? (
        <div style={{ display: "grid", gap: "0.4rem" }} data-testid="room-excel-check">
          <strong>
            Check of {file?.name}: {plan.sales.length} players on {plan.teams.length} teams, {plan.errors.length}{" "}
            {plan.errors.length === 1 ? "problem" : "problems"}
          </strong>
          {plan.teams.length ? (
            <div style={{ display: "grid", gap: "0.25rem", fontSize: "0.88rem" }}>
              {plan.teams.map((t) => (
                <div key={t.sheet} style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "baseline" }}>
                  <strong>{t.name}</strong>
                  {t.isNew ? <span className="pill highlight" style={{ fontSize: "0.68rem", padding: "0.08rem 0.45rem" }}>new team</span> : null}
                  <span className="subtle">
                    {t.players} players, spends {formatCurrencyShort(t.spent)}, purse left{" "}
                    {t.purseLeft < 0 ? `-${formatCurrencyShort(-t.purseLeft)}` : formatCurrencyShort(t.purseLeft)}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="notice">The file has no team sheets.</div>
          )}
          {plan.errors.map((e, i) => (
            <div className="notice warning" key={i}>
              <strong>{e.sheet ? `Sheet "${e.sheet}"${e.row ? `, row ${e.row}` : ""}` : "Check"}: </strong>
              {e.message}
            </div>
          ))}
        </div>
      ) : null}
      <div style={{ display: "flex", alignItems: "center", gap: "0.8rem", flexWrap: "wrap" }}>
        <button className="button" disabled={!clean || !file || busy !== null || Boolean(done)} onClick={() => file && void send(file, true)} type="button">
          {busy === "apply" ? "Importing…" : `Import ${plan?.sales.length ?? 0} players`}
        </button>
        {plan && plan.errors.length ? <span className="subtle">Fix the file and upload it again. Nothing was changed.</span> : null}
      </div>
    </div>
  );
}

/** "Excel" menu at the top of the room page (admin): export the file, or import it. */
export function RoomExcelMenu({ roomCode, mode }: { roomCode: string; mode: "auction" | "retention" }) {
  const [open, setOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [mounted, setMounted] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (!importing) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setImporting(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [importing]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  return (
    <div ref={wrap} style={{ position: "relative", display: "inline-block" }}>
      <button aria-expanded={open} aria-haspopup="menu" className="button secondary" onClick={() => setOpen((o) => !o)} type="button">
        Excel ▾
      </button>
      {open ? (
        <div
          role="menu"
          style={{ position: "absolute", right: 0, top: "calc(100% + 6px)", zIndex: 60, minWidth: 240, display: "grid", gap: "0.3rem", padding: "0.5rem", borderRadius: 12, border: "1px solid var(--border)", background: "var(--surface-popover, #10141d)", boxShadow: "0 12px 30px rgba(0,0,0,0.4)" }}
        >
          <a className="button ghost" href={`/api/rooms/${roomCode}/excel`} onClick={() => setOpen(false)} role="menuitem" style={{ justifyContent: "flex-start" }}>
            Export teams file
          </a>
          <button
            className="button ghost"
            onClick={() => {
              setOpen(false);
              setImporting(true);
            }}
            role="menuitem"
            style={{ justifyContent: "flex-start" }}
            type="button"
          >
            Import teams file…
          </button>
        </div>
      ) : null}
      {mounted && importing
        ? createPortal(
            <div className="app-modal-backdrop" onClick={() => setImporting(false)}>
              <div aria-label="Import teams file" aria-modal="true" className="app-modal" onClick={(e) => e.stopPropagation()} role="dialog" style={{ maxWidth: 640, width: "min(640px, 94vw)", maxHeight: "90vh", overflow: "auto" }}>
                <div className="app-modal-head" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem" }}>
                  <h3 style={{ margin: 0 }}>{mode === "retention" ? "Import retained players" : "Import auction result"}</h3>
                  <button aria-label="Close" className="button ghost" onClick={() => setImporting(false)} style={{ minHeight: 40, minWidth: 40, padding: 0 }} type="button">
                    ×
                  </button>
                </div>
                <RoomExcelImport mode={mode} roomCode={roomCode} />
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
