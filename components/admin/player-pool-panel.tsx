"use client";

/**
 * Global player pool (superadmin). Every new room gets the active players here.
 * Sources: Cricbuzz squads (API), the built-in IPL 2026 list, a CSV/XLSX file,
 * or one player at a time with a photo.
 */

import Papa from "papaparse";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";

import { formatAmountInput, formatCurrencyShort, parseAmountInput, toErrorMessage } from "@/lib/utils";

const ROLES = ["Batsman", "Bowler", "All-Rounder", "Wicketkeeper"];
const TEAMS = ["CSK", "MI", "RCB", "KKR", "SRH", "RR", "GT", "LSG", "DC", "PBKS"];

interface PoolPlayer {
  id: string;
  name: string;
  role: string;
  iplTeam: string | null;
  nationality: string | null;
  basePrice: number | null;
  photoUrl: string | null;
  cricbuzzId: string | null;
  isActive: boolean;
  source: string;
}

interface PoolSettings {
  season: string;
  cronEnabled: boolean;
  cricbuzzSeriesId: string | null;
  seasonStart: string | null;
  seasonEnd: string | null;
}

interface StatsRun {
  status: string;
  message: string | null;
  trigger: string;
  finishedAt: string | null;
  matchesNew: number;
  lotsUpdated: number;
  unmatched: string[];
}

interface PoolResponse {
  ok: boolean;
  error?: string;
  players?: PoolPlayer[];
  settings?: PoolSettings;
  runs?: StatsRun[];
  lastStatsUpdate?: string | null;
  cronConfigured?: boolean;
  apiConfigured?: boolean;
}

interface Draft {
  name: string;
  role: string;
  iplTeam: string;
  nationality: string;
  basePrice: string;
  photoUrl: string;
  isActive: boolean;
}

const EMPTY_DRAFT: Draft = { name: "", role: "Batsman", iplTeam: "", nationality: "", basePrice: "", photoUrl: "", isActive: true };

function toDraft(player: PoolPlayer): Draft {
  return {
    name: player.name,
    role: player.role,
    iplTeam: player.iplTeam ?? "",
    nationality: player.nationality ?? "",
    basePrice: player.basePrice == null ? "" : formatAmountInput(player.basePrice),
    photoUrl: player.photoUrl ?? "",
    isActive: player.isActive,
  };
}

function fromDraft(draft: Draft, cricbuzzId: string | null = null) {
  return {
    name: draft.name,
    role: draft.role,
    iplTeam: draft.iplTeam || null,
    nationality: draft.nationality || null,
    basePrice: draft.basePrice.trim() ? parseAmountInput(draft.basePrice) : null,
    photoUrl: draft.photoUrl || null,
    isActive: draft.isActive,
    cricbuzzId,
  };
}

const formatTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "never";

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T & { ok?: boolean; error?: string; message?: string };
  if (!res.ok || data.ok === false) throw new Error(data.error ?? data.message ?? `Request failed (${res.status}).`);
  return data;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

// ── File import ──────────────────────────────────────────────────────────────

async function readTabularRows(file: File): Promise<Record<string, unknown>[]> {
  const ext = file.name.split(".").pop()?.toLowerCase();
  if (ext === "csv") {
    const text = await file.text();
    return new Promise((resolve, reject) => {
      Papa.parse<Record<string, unknown>>(text, {
        header: true,
        skipEmptyLines: true,
        complete: (r) => resolve(r.data),
        error: (e: Error) => reject(e),
      });
    });
  }
  if (ext === "xlsx" || ext === "xls") {
    const XLSX = await import("xlsx");
    const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
    return XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[wb.SheetNames[0]!]!, { defval: "" });
  }
  throw new Error("Only CSV and Excel files are supported.");
}

function rowsToPlayers(rows: Record<string, unknown>[]) {
  const key = (k: string) => k.trim().toLowerCase().replace(/[\s_-]+/g, "");
  return rows
    .map((row) => {
      const r = Object.fromEntries(Object.entries(row).map(([k, v]) => [key(k), String(v ?? "").trim()]));
      const price = r.baseprice ?? "";
      return {
        name: r.name || r.player || "",
        role: r.role || "",
        iplTeam: r.iplteam || r.team || null,
        nationality: r.nationality || r.country || null,
        basePrice: price ? (/^\d+$/.test(price) ? Number(price) : parseAmountInput(price)) : null,
        photoUrl: r.photourl || r.photo || null,
        cricbuzzId: r.cricbuzzid || null,
      };
    })
    .filter((p) => p.name && p.role);
}

// ── Player form ──────────────────────────────────────────────────────────────

function PlayerFields({ draft, onChange, disabled }: { draft: Draft; onChange: (d: Draft) => void; disabled: boolean }) {
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "0.6rem" }}>
      <div className="field" style={{ marginBottom: 0 }}>
        <label>Name</label>
        <input className="input" value={draft.name} disabled={disabled} onChange={(e) => set({ name: e.target.value })} required />
      </div>
      <div className="field" style={{ marginBottom: 0 }}>
        <label>Role</label>
        <select className="select" value={draft.role} disabled={disabled} onChange={(e) => set({ role: e.target.value })}>
          {ROLES.map((role) => <option key={role} value={role}>{role}</option>)}
        </select>
      </div>
      <div className="field" style={{ marginBottom: 0 }}>
        <label>IPL team</label>
        <input className="input" list="ipl-team-codes" value={draft.iplTeam} disabled={disabled} placeholder="CSK" onChange={(e) => set({ iplTeam: e.target.value.toUpperCase() })} />
      </div>
      <div className="field" style={{ marginBottom: 0 }}>
        <label>Nationality</label>
        <input className="input" value={draft.nationality} disabled={disabled} placeholder="India" onChange={(e) => set({ nationality: e.target.value })} />
      </div>
      <div className="field" style={{ marginBottom: 0 }}>
        <label>Base price</label>
        <input className="input" value={draft.basePrice} disabled={disabled} placeholder="Room increment" onChange={(e) => set({ basePrice: e.target.value })} />
      </div>
      <div className="field" style={{ marginBottom: 0 }}>
        <label>Photo URL (https)</label>
        <input className="input" value={draft.photoUrl} disabled={disabled} placeholder="or upload below" onChange={(e) => set({ photoUrl: e.target.value })} />
      </div>
      <label style={{ display: "flex", alignItems: "center", gap: "0.4rem", fontSize: "0.85rem" }}>
        <input type="checkbox" checked={draft.isActive} disabled={disabled} onChange={(e) => set({ isActive: e.target.checked })} />
        In pool (new rooms get this player)
      </label>
      <datalist id="ipl-team-codes">{TEAMS.map((t) => <option key={t} value={t} />)}</datalist>
    </div>
  );
}

function Photo({ url, name, size = 40 }: { url: string | null; name: string; size?: number }) {
  const initials = name.split(/\s+/).map((w) => w[0] ?? "").join("").slice(0, 2).toUpperCase();
  return url ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt={name} width={size} height={size} style={{ width: size, height: size, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }} />
  ) : (
    <span aria-hidden style={{ width: size, height: size, borderRadius: "50%", display: "inline-grid", placeItems: "center", flexShrink: 0, background: "rgba(99,102,241,0.15)", fontSize: "0.75rem", fontWeight: 700 }}>
      {initials}
    </span>
  );
}

// ── Panel ────────────────────────────────────────────────────────────────────

export function PlayerPoolPanel() {
  const [data, setData] = useState<PoolResponse | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [seasonDraft, setSeasonDraft] = useState("");
  const [newPlayer, setNewPlayer] = useState<Draft>(EMPTY_DRAFT);
  const [newPhoto, setNewPhoto] = useState<File | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Draft>(EMPTY_DRAFT);
  const [search, setSearch] = useState("");
  const [teamFilter, setTeamFilter] = useState("");

  const load = useCallback(async () => {
    try {
      const next = await call<PoolResponse>("/api/admin/player-pool");
      setData(next);
      setSeasonDraft((current) => current || next.settings?.season || "");
    } catch (err) {
      setError(toErrorMessage(err));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function run(label: string, action: () => Promise<string>) {
    setBusy(label);
    setMessage(null);
    setError(null);
    try {
      setMessage(await action());
      await load();
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  const players = useMemo(() => data?.players ?? [], [data]);
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return players.filter((p) =>
      (!teamFilter || (teamFilter === "-" ? !p.iplTeam : p.iplTeam === teamFilter)) &&
      (!q || p.name.toLowerCase().includes(q) || (p.nationality ?? "").toLowerCase().includes(q)),
    );
  }, [players, search, teamFilter]);
  const activeCount = players.filter((p) => p.isActive).length;
  const teams = useMemo(() => [...new Set(players.map((p) => p.iplTeam).filter(Boolean) as string[])].sort(), [players]);
  const settings = data?.settings;

  async function uploadPhoto(playerId: string, file: File) {
    const form = new FormData();
    form.append("file", file);
    await call(`/api/admin/player-pool/${playerId}/photo`, { method: "POST", body: form });
  }

  function onAdd(event: FormEvent) {
    event.preventDefault();
    void run("add", async () => {
      const { player } = await call<{ player: PoolPlayer }>("/api/admin/player-pool", json("POST", fromDraft(newPlayer)));
      if (newPhoto) await uploadPhoto(player.id, newPhoto);
      setNewPlayer(EMPTY_DRAFT);
      setNewPhoto(null);
      return `${player.name} added to the pool. Use "Push pool to rooms" to add him to rooms that have not started.`;
    });
  }

  function onSaveEdit(player: PoolPlayer) {
    void run("edit", async () => {
      await call(`/api/admin/player-pool/${player.id}`, json("PATCH", fromDraft(editDraft, player.cricbuzzId)));
      setEditingId(null);
      return `${editDraft.name} saved.`;
    });
  }

  function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    void run("file", async () => {
      const rows = rowsToPlayers(await readTabularRows(file));
      if (rows.length === 0) throw new Error("No rows with a name and a role were found.");
      const r = await call<{ added: number; updated: number; skipped: number }>(
        "/api/admin/player-pool/import",
        json("POST", { source: "file", players: rows }),
      );
      return `File: ${r.added} added, ${r.updated} updated, ${r.skipped} duplicate rows skipped.`;
    });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1.25rem" }}>
      {/* Settings and status */}
      <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap", alignItems: "flex-end" }}>
        <div className="field" style={{ marginBottom: 0 }}>
          <label>Season (new rooms + stats job)</label>
          <input className="input" style={{ maxWidth: "7rem" }} value={seasonDraft} onChange={(e) => setSeasonDraft(e.target.value)} disabled={!!busy} />
        </div>
        <button
          className="button ghost"
          type="button"
          disabled={!!busy || !seasonDraft || seasonDraft === settings?.season}
          onClick={() => void run("season", async () => {
            await call("/api/admin/player-pool/settings", json("PATCH", { season: seasonDraft }));
            return `Season set to ${seasonDraft}. New rooms use it from now on.`;
          })}
        >
          Save season
        </button>
        <label style={{ display: "flex", alignItems: "center", gap: "0.4rem", fontSize: "0.85rem", paddingBottom: "0.5rem" }}>
          <input
            type="checkbox"
            checked={settings?.cronEnabled ?? true}
            disabled={!!busy || !settings}
            onChange={(e) => {
              const cronEnabled = e.target.checked;
              void run("cron", async () => {
                await call("/api/admin/player-pool/settings", json("PATCH", { cronEnabled }));
                return cronEnabled ? "Daily stats job switched on." : "Daily stats job switched off.";
              });
            }}
          />
          Daily stats job (00:15 IST)
        </label>
      </div>

      <div className="pill-row" style={{ fontSize: "0.78rem" }}>
        <span className="pill">{players.length} players · {activeCount} in pool</span>
        <span className="pill">Cricbuzz key: {data?.apiConfigured ? "set" : "missing"}</span>
        <span className="pill">CRON_SECRET: {data?.cronConfigured ? "set" : "missing"}</span>
        <span className="pill">
          Series: {settings?.cricbuzzSeriesId ?? "not linked"}
          {settings?.seasonStart ? ` (${settings.seasonStart} → ${settings.seasonEnd ?? "?"})` : ""}
        </span>
        <span className="pill">Stats last changed: {formatTime(data?.lastStatsUpdate)}</span>
      </div>

      {/* Sources and actions */}
      <div style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap" }}>
        <button
          className="button secondary"
          type="button"
          disabled={!!busy || !data?.apiConfigured}
          title="About 11 Cricbuzz API calls"
          onClick={() => void run("cricbuzz", async () => {
            const r = await call<{ added: number; updated: number; deactivated: number; series: string; squadPlayers: number }>(
              "/api/admin/player-pool/import",
              json("POST", { source: "cricbuzz", season: seasonDraft || settings?.season }),
            );
            return `${r.series}: ${r.squadPlayers} squad players. ${r.added} added, ${r.updated} updated, ${r.deactivated} no longer in a squad (taken out of the pool).`;
          })}
        >
          {busy === "cricbuzz" ? "Importing…" : `Import IPL ${seasonDraft || settings?.season || ""} squads (Cricbuzz)`}
        </button>
        <button
          className="button ghost"
          type="button"
          disabled={!!busy}
          onClick={() => void run("default", async () => {
            const r = await call<{ added: number; updated: number }>("/api/admin/player-pool/import", json("POST", { source: "default" }));
            return `Built-in IPL 2026 list: ${r.added} added, ${r.updated} updated.`;
          })}
        >
          Import built-in IPL 2026 list
        </button>
        <label className="button ghost" style={{ cursor: busy ? "not-allowed" : "pointer" }}>
          {busy === "file" ? "Reading…" : "Upload CSV / XLSX"}
          <input type="file" accept=".csv,.xlsx,.xls" hidden disabled={!!busy} onChange={onFile} />
        </label>
        <button
          className="button"
          type="button"
          disabled={!!busy}
          onClick={() => void run("rooms", async () => {
            const r = await call<{ rooms: number; roomsChanged: number; added: number; linked: number; errors: string[] }>(
              "/api/admin/player-pool/sync-rooms",
              { method: "POST" },
            );
            return `${r.rooms} rooms checked: ${r.added} lots added (rooms not started), ${r.linked} linked.` +
              (r.errors.length ? ` Errors: ${r.errors.join("; ")}` : "");
          })}
        >
          {busy === "rooms" ? "Pushing…" : "Push pool to rooms"}
        </button>
      </div>
      <div className="subtle" style={{ fontSize: "0.78rem", marginTop: "-0.6rem" }}>
        File columns: <code>name</code>, <code>role</code>, optional <code>ipl team</code>, <code>nationality</code>,{" "}
        <code>base price</code> (50L, 2Cr or rupees), <code>photo url</code>, <code>cricbuzz id</code>. Imports add or update; they never delete.
      </div>

      <div style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap" }}>
        <button
          className="button secondary"
          type="button"
          disabled={!!busy || !data?.apiConfigured}
          onClick={() => void run("fetch", async () => {
            const r = await call<{ message: string }>("/api/admin/player-pool/sync-stats", json("POST", { mode: "fetch" }));
            return `Stats job: ${r.message}`;
          })}
        >
          {busy === "fetch" ? "Fetching…" : "Fetch new match stats now"}
        </button>
        <button
          className="button ghost"
          type="button"
          disabled={!!busy}
          onClick={() => void run("recompute", async () => {
            const r = await call<{ result: { matches: number; playersMatched: number; lotsUpdated: number; roomsUpdated: number; unmatched: string[] } }>(
              "/api/admin/player-pool/sync-stats",
              json("POST", { mode: "recompute" }),
            );
            const x = r.result;
            return `${x.matches} matches → ${x.playersMatched} players; ${x.lotsUpdated} lots changed in ${x.roomsUpdated} rooms.` +
              (x.unmatched.length ? ` Not in the pool: ${x.unmatched.slice(0, 12).join(", ")}${x.unmatched.length > 12 ? "…" : ""}` : "");
          })}
        >
          Rebuild stats from stored matches
        </button>
      </div>

      {message && <div className="notice success">{message}</div>}
      {error && <div className="notice warning">{error}</div>}

      {(data?.runs?.length ?? 0) > 0 && (
        <details>
          <summary className="subtle" style={{ cursor: "pointer", fontSize: "0.85rem" }}>Recent stats runs</summary>
          <div style={{ display: "grid", gap: "0.35rem", marginTop: "0.5rem", fontSize: "0.8rem" }}>
            {data!.runs!.map((r, i) => (
              <div key={i}>
                <strong style={{ color: r.status === "error" ? "#f87171" : r.status === "ok" ? "#4ade80" : undefined }}>{r.status}</strong>{" "}
                {formatTime(r.finishedAt)} · {r.trigger} · {r.matchesNew} new · {r.lotsUpdated} lots — {r.message}
                {r.unmatched.length ? <span className="subtle"> · not in pool: {r.unmatched.slice(0, 8).join(", ")}</span> : null}
              </div>
            ))}
          </div>
        </details>
      )}

      {/* Manual add */}
      <form onSubmit={onAdd} style={{ borderTop: "1px solid rgba(255,255,255,0.06)", paddingTop: "1rem", display: "grid", gap: "0.6rem" }}>
        <h3 style={{ margin: 0, fontSize: "0.92rem" }}>Add a player</h3>
        <PlayerFields draft={newPlayer} onChange={setNewPlayer} disabled={!!busy} />
        <div style={{ display: "flex", gap: "0.6rem", alignItems: "center", flexWrap: "wrap" }}>
          <input className="input" type="file" accept="image/jpeg,image/png,image/webp" disabled={!!busy} style={{ maxWidth: "320px" }} onChange={(e) => setNewPhoto(e.target.files?.[0] ?? null)} />
          <button className="button" type="submit" disabled={!!busy || !newPlayer.name.trim()}>
            {busy === "add" ? "Adding…" : "Add player"}
          </button>
        </div>
      </form>

      {/* List */}
      <div style={{ borderTop: "1px solid rgba(255,255,255,0.06)", paddingTop: "1rem", display: "grid", gap: "0.6rem" }}>
        <div style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="field" style={{ marginBottom: 0, flex: 1, minWidth: "200px" }}>
            <label>Search</label>
            <input className="input" value={search} placeholder="Name or nationality" onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label>IPL team</label>
            <select className="select" value={teamFilter} onChange={(e) => setTeamFilter(e.target.value)}>
              <option value="">All</option>
              {teams.map((t) => <option key={t} value={t}>{t}</option>)}
              <option value="-">No team</option>
            </select>
          </div>
          <div className="subtle" style={{ fontSize: "0.8rem", paddingBottom: "0.5rem" }}>{visible.length} shown</div>
        </div>

        {!data ? <p className="subtle">Loading…</p> : visible.length === 0 ? <p className="subtle">No players. Import a list or add one above.</p> : (
          <div style={{ display: "grid", gap: "0.35rem", maxHeight: "560px", overflowY: "auto" }}>
            {visible.map((player) => (
              <div key={player.id} style={{ padding: "0.5rem 0.6rem", borderRadius: "10px", background: "rgba(255,255,255,0.03)", opacity: player.isActive ? 1 : 0.55 }}>
                {editingId === player.id ? (
                  <div style={{ display: "grid", gap: "0.6rem" }}>
                    <PlayerFields draft={editDraft} onChange={setEditDraft} disabled={!!busy} />
                    <div style={{ display: "flex", gap: "0.5rem" }}>
                      <button className="button" type="button" disabled={!!busy} onClick={() => onSaveEdit(player)}>Save</button>
                      <button className="button ghost" type="button" onClick={() => setEditingId(null)}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: "flex", alignItems: "center", gap: "0.65rem", flexWrap: "wrap" }}>
                    <Photo url={player.photoUrl} name={player.name} />
                    <div style={{ flex: 1, minWidth: "180px" }}>
                      <div style={{ fontWeight: 600 }}>{player.name}{!player.isActive && <span className="subtle"> · not in pool</span>}</div>
                      <div className="subtle" style={{ fontSize: "0.78rem" }}>
                        {player.role} · {player.iplTeam ?? "no team"} · {player.nationality ?? "nationality —"} ·{" "}
                        {player.basePrice != null ? formatCurrencyShort(player.basePrice) : "room increment"} · {player.source}
                      </div>
                    </div>
                    <label className="button ghost" style={{ fontSize: "0.78rem", padding: "0.3rem 0.6rem", cursor: "pointer" }}>
                      Photo
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        hidden
                        disabled={!!busy}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (file) void run("photo", async () => { await uploadPhoto(player.id, file); return `Photo saved for ${player.name}.`; });
                        }}
                      />
                    </label>
                    <button className="button ghost" type="button" style={{ fontSize: "0.78rem", padding: "0.3rem 0.6rem" }} disabled={!!busy}
                      onClick={() => { setEditingId(player.id); setEditDraft(toDraft(player)); }}>
                      Edit
                    </button>
                    <button className="button ghost" type="button" style={{ fontSize: "0.78rem", padding: "0.3rem 0.6rem", color: "var(--error, #f87171)" }} disabled={!!busy}
                      onClick={() => {
                        if (!window.confirm(`Delete ${player.name} from the pool? Rooms keep their copy, but it stops getting stats.`)) return;
                        void run("delete", async () => {
                          await call(`/api/admin/player-pool/${player.id}`, { method: "DELETE" });
                          return `${player.name} deleted from the pool.`;
                        });
                      }}>
                      Delete
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
