"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toErrorMessage } from "@/lib/utils";
import { call, json } from "@/lib/client/admin-api";
import { MatchUpdatesPanel } from "@/components/admin/match-updates-panel";
import { PlayerPoolPanel } from "@/components/admin/player-pool-panel";
import { DrawerSection } from "@/components/room/drawer-section";

// ── Types ─────────────────────────────────────────────────────────────────────

interface MatchSource {
  sourceLabel: string;
  calculatedPoints: Record<string, number>;
  accepted: boolean;
  pushedAt: string | null;
}

interface MatchComparison {
  matchId: string;
  matchDate: string;
  teams: string[];
  sources: Record<string, MatchSource>;
}

/** A pool player with the season's stats (GET /api/admin/player-stats). */
interface PlayerRow {
  id: string;
  uid: string;
  name: string;
  role: string;
  stats: Record<string, unknown>;
  totalPoints: number;
}

const STAT_GROUPS: Array<{ label: string; fields: Array<{ key: string; label: string }> }> = [
  {
    label: "Batting",
    fields: [
      { key: "runs", label: "Runs" },
      { key: "balls_faced", label: "Balls faced" },
      { key: "fours", label: "Fours" },
      { key: "sixes", label: "Sixes" },
      { key: "ducks", label: "Ducks" },
    ],
  },
  {
    label: "Bowling",
    fields: [
      { key: "wickets", label: "Wickets" },
      { key: "balls_bowled", label: "Balls bowled" },
      { key: "runs_conceded", label: "Runs conceded" },
      { key: "maiden_overs", label: "Maiden overs" },
      { key: "lbw_bowled_wickets", label: "LBW/Bowled wkts" },
    ],
  },
  {
    label: "Fielding",
    fields: [
      { key: "catches", label: "Catches" },
      { key: "stumpings", label: "Stumpings" },
      { key: "run_outs_direct", label: "Run-outs (direct)" },
      { key: "run_outs_indirect", label: "Run-outs (indirect)" },
    ],
  },
  {
    label: "Bonus pts (pre-computed per match)",
    fields: [
      { key: "dot_ball_pts", label: "Dot ball pts" },
      { key: "milestone_runs_pts", label: "Milestone runs pts" },
      { key: "milestone_wkts_pts", label: "Milestone wkts pts" },
      { key: "sr_pts", label: "Strike rate pts" },
      { key: "economy_pts", label: "Economy pts" },
      { key: "catch_bonus_pts", label: "Catch bonus pts" },
    ],
  },
  {
    label: "Appearances",
    fields: [
      { key: "lineup_appearances", label: "Lineup appearances" },
      { key: "matches_played", label: "Matches played" },
    ],
  },
];

// ── Helpers ───────────────────────────────────────────────────────────────────

function totalPts(pts: Record<string, number>): number {
  return Object.values(pts).reduce((s, v) => s + v, 0);
}

function topScorers(pts: Record<string, number>, n = 5): Array<[string, number]> {
  return Object.entries(pts).sort((a, b) => b[1] - a[1]).slice(0, n);
}

// ── Tab: Score Sync ───────────────────────────────────────────────────────────

function ScoreSyncTab() {
  // Empty until the pool season is known.
  const [season, setSeason] = useState("");
  const [selectedProvider, setSelectedProvider] = useState<string | null>(null);
  const [providers, setProviders] = useState<Array<{ id: string; label: string; configured: boolean }>>([]);
  const [fetching, setFetching] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [accepting, setAccepting] = useState<string | null>(null);
  const [acceptingAll, setAcceptingAll] = useState(false);
  const [comparison, setComparison] = useState<MatchComparison[]>([]);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [syncResult, setSyncResult] = useState<string | null>(null);
  const [fileRef, setFileRef] = useState<HTMLInputElement | null>(null);
  const [syncMode, setSyncMode] = useState<"fetch" | "upload" | "json">("fetch");

  useEffect(() => {
    call<{ season: string }>("/api/admin/player-pool/settings").then((r) => setSeason(r.season)).catch((err) => setFetchError(toErrorMessage(err)));
  }, []);

  // Load stored comparison on mount / season change
  useEffect(() => {
    if (!/^\d{4}$/.test(season)) return;
    async function load() {
      try {
        const res = await fetch(`/api/admin/live-sync?season=${season}`);
        const data = (await res.json()) as { ok: boolean; comparison?: MatchComparison[]; providers?: typeof providers };
        if (data.ok) {
          setComparison(data.comparison ?? []);
          setProviders(data.providers ?? []);
        }
      } catch { /* ignore */ }
    }
    void load();
  }, [season]);

  useEffect(() => {
    if (!selectedProvider) {
      const first = providers.find((p) => p.configured);
      if (first) setSelectedProvider(first.id);
    }
  }, [providers, selectedProvider]);

  const handleCricsheetSync = useCallback(async () => {
    setSyncing(true);
    setSyncResult(null);
    setFetchError(null);
    try {
      let response: Response;
      if (syncMode === "upload" || syncMode === "json") {
        const file = fileRef?.files?.[0];
        if (!file) { setFetchError("Select a file first."); setSyncing(false); return; }
        const form = new FormData();
        form.append("file", file);
        form.append("season", season);
        response = await fetch("/api/admin/cricsheet-sync", { method: "POST", body: form });
      } else {
        response = await fetch("/api/admin/cricsheet-sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ season }),
        });
      }
      const data = (await response.json()) as { ok: boolean; error?: string; matchesProcessed?: number; matchesUpserted?: number; matchesAlreadyAccepted?: number };
      if (!response.ok || !data.ok) { setFetchError(data.error ?? "Sync failed."); return; }
      setSyncResult(`Done. ${data.matchesUpserted ?? 0} new matches stored. ${data.matchesAlreadyAccepted ?? 0} already accepted.`);
    } catch (err) {
      setFetchError(toErrorMessage(err));
    } finally {
      setSyncing(false);
    }
  }, [season, syncMode, fileRef]);

  const handleLiveFetch = useCallback(async () => {
    setFetching(true);
    setFetchError(null);
    try {
      const res = await fetch("/api/admin/live-sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ season, provider: selectedProvider }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string; comparison?: MatchComparison[]; providers?: typeof providers; matchesFetched?: number };
      if (!res.ok || !data.ok) { setFetchError(data.error ?? "Fetch failed."); if (data.providers) setProviders(data.providers); return; }
      setComparison(data.comparison ?? []);
      if (data.providers) setProviders(data.providers);
    } catch (err) {
      setFetchError(toErrorMessage(err));
    } finally {
      setFetching(false);
    }
  }, [season, selectedProvider]);

  async function handleAccept(matchId: string, source: string) {
    setAccepting(matchId);
    try {
      const res = await fetch("/api/admin/accept-match", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ matchId, source }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string; roomsUpdated?: number; playersUpdated?: number };
      if (!res.ok || !data.ok) throw new Error(data.error ?? "Accept failed.");
      // Optimistically mark accepted in local state
      setComparison((prev) =>
        prev.map((m) => {
          if (m.matchId !== matchId) return m;
          const newSources = Object.fromEntries(
            Object.entries(m.sources).map(([k, v]) => [k, { ...v, accepted: k === source }]),
          );
          return { ...m, sources: newSources };
        }),
      );
      setSyncResult(`Match accepted. ${data.roomsUpdated} rooms updated, ${data.playersUpdated} players updated.`);
    } catch (err) {
      alert(toErrorMessage(err));
    } finally {
      setAccepting(null);
    }
  }

  async function handleAcceptSeason() {
    setAcceptingAll(true);
    setSyncResult(null);
    try {
      const res = await fetch("/api/admin/accept-season", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ season }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string; accepted?: number; pushed?: number };
      if (!res.ok || !data.ok) throw new Error(data.error ?? "Bulk accept failed.");
      setSyncResult(`Season accepted: ${data.accepted} matches accepted, ${data.pushed} pushed to all rooms.`);
      // Reload comparison
      const reload = await fetch(`/api/admin/live-sync?season=${season}`);
      const reloadData = (await reload.json()) as { ok: boolean; comparison?: MatchComparison[] };
      if (reloadData.ok) setComparison(reloadData.comparison ?? []);
    } catch (err) {
      alert(toErrorMessage(err));
    } finally {
      setAcceptingAll(false);
    }
  }

  const pendingCount = comparison.reduce((count, m) => {
    const hasAccepted = Object.values(m.sources).some((s) => s.accepted);
    return hasAccepted ? count : count + 1;
  }, 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
      <MatchUpdatesPanel />

      {/* Cricsheet Sync */}
      <div className="panel" style={{ borderColor: "rgba(56,189,248,0.2)", background: "rgba(56,189,248,0.03)" }}>
        <span className="eyebrow">Ball-by-ball data</span>
        <h2 style={{ marginTop: "0.4rem", marginBottom: "1rem" }}>Cricsheet Sync</h2>

        <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap", alignItems: "flex-end", marginBottom: "1rem" }}>
          <div className="field" style={{ marginBottom: 0 }}>
            <label>Season</label>
            <input aria-label="Season"
              className="input"
              style={{ maxWidth: "7rem" }}
              type="text"
              value={season}
              onChange={(e) => setSeason(e.target.value)}
              disabled={syncing}
            />
          </div>
          <div style={{ display: "flex", gap: "0.5rem" }}>
            {(["fetch", "upload", "json"] as const).map((m) => (
              <button key={m} className={`button ${syncMode === m ? "" : "ghost"}`} onClick={() => setSyncMode(m)} disabled={syncing} type="button">
                {m === "fetch" ? "Auto-fetch" : m === "upload" ? "Upload ZIP" : "Upload JSON"}
              </button>
            ))}
          </div>
        </div>

        {(syncMode === "upload" || syncMode === "json") && (
          <div className="field" style={{ marginBottom: "1rem" }}>
            <label>{syncMode === "json" ? "Single match JSON" : "Full season ZIP"}</label>
            <input aria-label={syncMode === "json" ? "Single match JSON" : "Full season ZIP"}
              className="input"
              type="file"
              accept={syncMode === "json" ? ".json" : ".zip"}
              ref={(el) => setFileRef(el)}
              disabled={syncing}
            />
          </div>
        )}

        {syncResult && <div className="notice success" style={{ marginBottom: "0.75rem" }}>{syncResult}</div>}
        {fetchError && <div className="notice warning" style={{ marginBottom: "0.75rem" }}>{fetchError}</div>}

        <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
          <button className="button secondary" onClick={() => void handleCricsheetSync()} disabled={syncing} type="button">
            {syncing ? "Syncing..." : "Sync Cricsheet data"}
          </button>
          {pendingCount > 0 && (
            <button className="button" onClick={() => void handleAcceptSeason()} disabled={acceptingAll} type="button">
              {acceptingAll ? "Pushing..." : `Accept all pending (${pendingCount} matches) → all rooms`}
            </button>
          )}
        </div>
      </div>

      {/* Live Web Sync */}
      <div className="panel" style={{ borderColor: "rgba(99,220,120,0.2)", background: "rgba(99,220,120,0.03)" }}>
        <span className="eyebrow">API data</span>
        <h2 style={{ marginTop: "0.4rem", marginBottom: "1rem" }}>Live Web Sync</h2>

        <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap", alignItems: "flex-end", marginBottom: "1rem" }}>
          {providers.length > 0 && (
            <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
              {providers.map((p) => (
                <button
                  key={p.id}
                  className={`pill ${selectedProvider === p.id ? "highlight" : ""}`}
                  disabled={!p.configured || fetching}
                  onClick={() => setSelectedProvider(p.id)}
                  type="button"
                  style={{ fontSize: "0.78rem", opacity: p.configured ? 1 : 0.5, cursor: p.configured ? "pointer" : "not-allowed" }}
                  title={p.configured ? "API key configured" : "API key missing"}
                >
                  {p.label} {selectedProvider === p.id ? "(Selected)" : p.configured ? "(Ready)" : "(No key)"}
                </button>
              ))}
            </div>
          )}
          <button className="button secondary" onClick={() => void handleLiveFetch()} disabled={fetching || !selectedProvider} type="button" style={{ marginTop: "auto" }}>
            {fetching ? "Fetching..." : `Fetch Live Scores${selectedProvider ? ` (${providers.find((p) => p.id === selectedProvider)?.label ?? selectedProvider})` : ""}`}
          </button>
        </div>
      </div>

      {/* Pending Matches */}
      {comparison.length > 0 && (
        <div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.75rem" }}>
            <h2 style={{ margin: 0 }}>
              Matches ({comparison.length})
              {pendingCount > 0 && <span className="pill" style={{ marginLeft: "0.5rem", fontSize: "0.78rem" }}>{pendingCount} pending</span>}
            </h2>
          </div>

          {comparison.map((match) => {
            const sourceKeys = Object.keys(match.sources);
            const acceptedSource = sourceKeys.find((k) => match.sources[k]?.accepted);
            const isProcessing = accepting === match.matchId;

            return (
              <div key={match.matchId} className="panel results-panel-accent" style={{ padding: "1rem", marginBottom: "0.75rem" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", flexWrap: "wrap", marginBottom: "0.75rem" }}>
                  <div>
                    <div style={{ fontSize: "0.78rem", color: "var(--subtle, #888)" }}>{match.matchDate}</div>
                    <strong>{match.teams.join(" vs ") || match.matchId}</strong>
                  </div>
                  {acceptedSource && (
                    <span className="pill highlight" style={{ fontSize: "0.78rem" }}>
                      Accepted: {match.sources[acceptedSource]?.sourceLabel ?? acceptedSource}
                      {match.sources[acceptedSource]?.pushedAt && " · pushed"}
                    </span>
                  )}
                </div>

                <div className="source-comparison-grid" style={{ display: "grid", gridTemplateColumns: `repeat(${Math.max(sourceKeys.length, 1)}, 1fr)`, gap: "0.75rem" }}>
                  {sourceKeys.map((srcKey) => {
                    const sd = match.sources[srcKey]!;
                    const top = topScorers(sd.calculatedPoints);
                    const total = totalPts(sd.calculatedPoints);

                    return (
                      <div
                        key={srcKey}
                        style={{
                          background: sd.accepted ? "rgba(34, 152, 92, 0.1)" : "var(--surface-inset)",
                          border: `1px solid ${sd.accepted ? "rgba(34, 152, 92, 0.36)" : "var(--border)"}`,
                          borderRadius: "8px",
                          padding: "0.75rem",
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "0.5rem" }}>
                          <strong style={{ fontSize: "0.85rem" }}>{sd.sourceLabel}</strong>
                          <span className="subtle" style={{ fontSize: "0.78rem" }}>{total} pts total</span>
                        </div>
                        <div style={{ fontSize: "0.8rem", marginBottom: "0.65rem" }}>
                          {top.map(([name, pts]) => (
                            <div key={name} style={{ display: "flex", justifyContent: "space-between", padding: "0.18rem 0", borderBottom: "1px solid var(--border)" }}>
                              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "70%" }}>{name}</span>
                              <strong>{pts}</strong>
                            </div>
                          ))}
                          {Object.keys(sd.calculatedPoints).length > 5 && (
                            <div className="subtle" style={{ fontSize: "0.76rem", marginTop: "0.25rem" }}>+{Object.keys(sd.calculatedPoints).length - 5} more</div>
                          )}
                        </div>
                        <button
                          className={`button ${sd.accepted ? "" : "ghost"}`}
                          disabled={isProcessing || sd.accepted}
                          onClick={() => void handleAccept(match.matchId, srcKey)}
                          style={{ width: "100%", fontSize: "0.82rem", padding: "0.45rem" }}
                          type="button"
                        >
                          {sd.accepted ? "Accepted" : isProcessing ? "Pushing to all rooms..." : "Accept + Push to all rooms"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

    </div>
  );
}

// ── Tab: Score Correction ─────────────────────────────────────────────────────

/** Corrects a pool player's points. The correction is the same in every room. */
function ScoreCorrectionTab() {
  const [players, setPlayers] = useState<PlayerRow[] | null>(null);
  const [season, setSeason] = useState("");
  const [search, setSearch] = useState("");
  const [selectedPlayerId, setSelectedPlayerId] = useState("");
  const [editedStats, setEditedStats] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await call<{ season: string; players: PlayerRow[] }>("/api/admin/player-stats");
      setPlayers(data.players);
      setSeason(data.season);
    } catch (err) {
      setError(toErrorMessage(err));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const selected = players?.find((p) => p.id === selectedPlayerId);

  useEffect(() => {
    setEditedStats(Object.fromEntries(
      STAT_GROUPS.flatMap((group) => group.fields).map(({ key }) => [key, String(selected?.stats[key] ?? 0)]),
    ));
  }, [selected]);

  async function handleSave() {
    if (!selected) return;
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const stats = Object.fromEntries(Object.entries(editedStats).map(([key, value]) => [key, Number(value) || 0]));
      await call("/api/admin/player-stats", json("PATCH", { playerId: selected.id, stats }));
      setMessage("Saved for every room.");
      await load();
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  if (!players) return error ? <div className="notice warning">{error}</div> : <p className="subtle">Loading players…</p>;
  const query = search.trim().toLowerCase();
  const shown = players.filter((p) => p.id === selectedPlayerId || !query || p.name.toLowerCase().includes(query) || p.uid.toLowerCase().includes(query));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Select player</h2>
        <p className="subtle" style={{ fontSize: "0.88rem" }}>
          IPL {season}. A correction changes this player&apos;s points in every room, and new matches still add on top.
        </p>
        <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap" }}>
          <div className="field" style={{ flex: 1, minWidth: "180px", marginBottom: 0 }}>
            <label>Search</label>
            <input aria-label="Search player" className="input" placeholder="Name or player ID" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div className="field" style={{ flex: 2, minWidth: "220px", marginBottom: 0 }}>
            <label>Player ({shown.length})</label>
            <select
              aria-label="Player"
              className="select"
              value={selectedPlayerId}
              onChange={(e) => { setSelectedPlayerId(e.target.value); setMessage(null); setError(null); }}
            >
              <option value="">— Select player —</option>
              {shown.map((p) => (
                <option key={p.id} value={p.id}>{p.name} ({p.role}) · {p.totalPoints} pts</option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {selected && (
        <div className="panel">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: "0.75rem", marginBottom: "1.25rem" }}>
            <div>
              <h2 style={{ margin: 0 }}>{selected.name}</h2>
              <div className="subtle" style={{ fontSize: "0.85rem", marginTop: "0.2rem" }}>
                {selected.role} · <span className="mono">{selected.uid}</span> · {selected.totalPoints} points
              </div>
            </div>
            <div style={{ display: "flex", gap: "0.65rem", alignItems: "center", flexWrap: "wrap" }}>
              {message && <span role="status" style={{ fontSize: "0.82rem", color: "var(--success)" }}>{message}</span>}
              {error && <span role="alert" style={{ fontSize: "0.82rem", color: "var(--danger)" }}>{error}</span>}
              <button className="button" onClick={() => void handleSave()} disabled={saving} type="button">
                {saving ? "Saving…" : "Save corrections"}
              </button>
            </div>
          </div>

          {STAT_GROUPS.map((group) => (
            <div key={group.label} style={{ marginBottom: "1.25rem" }}>
              <div className="eyebrow" style={{ marginBottom: "0.65rem" }}>{group.label}</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(155px, 1fr))", gap: "0.65rem" }}>
                {group.fields.map((field) => (
                  <div className="field" key={field.key} style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: "0.78rem" }}>{field.label}</label>
                    <input
                      aria-label={field.label}
                      className="input"
                      type="number"
                      step="any"
                      value={editedStats[field.key] ?? "0"}
                      onChange={(e) => setEditedStats((prev) => ({ ...prev, [field.key]: e.target.value }))}
                      disabled={saving}
                      style={{ fontSize: "0.88rem" }}
                    />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Tab: Superadmin Management ────────────────────────────────────────────────

function SuperadminTab() {
  const [superadmins, setSuperadmins] = useState<Array<{ id: string; email: string | null; display_name: string | null }>>([]);
  const [loading, setLoading] = useState(true);
  const [grantEmail, setGrantEmail] = useState("");
  const [revokeEmail, setRevokeEmail] = useState("");
  const [granting, setGranting] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function loadAdmins() {
    try {
      const res = await fetch("/api/admin/superadmin");
      const data = (await res.json()) as { ok: boolean; superadmins?: typeof superadmins };
      if (data.ok && data.superadmins) setSuperadmins(data.superadmins);
    } catch { /* ignore */ } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void loadAdmins(); }, []);

  async function handleGrant() {
    if (!grantEmail.trim()) return;
    setGranting(true);
    setMessage(null);
    try {
      const res = await fetch("/api/admin/superadmin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: grantEmail.trim(), grant: true }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string; message?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? "Failed.");
      setMessage(data.message ?? "Access granted.");
      setGrantEmail("");
      void loadAdmins();
    } catch (err) {
      setMessage(toErrorMessage(err));
    } finally {
      setGranting(false);
    }
  }

  async function handleRevoke() {
    const target = revokeEmail.trim();
    if (!target) return;
    const confirmed = typeof window !== "undefined"
      ? window.confirm(`Revoke superadmin access from ${target}? They will immediately lose access to /admin and all superadmin APIs.`)
      : true;
    if (!confirmed) return;
    setRevoking(true);
    setMessage(null);
    try {
      const res = await fetch("/api/admin/superadmin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: target, grant: false }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string; message?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? "Failed.");
      setMessage(data.message ?? "Access revoked.");
      setRevokeEmail("");
      void loadAdmins();
    } catch (err) {
      setMessage(toErrorMessage(err));
    } finally {
      setRevoking(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
      {/* Current superadmins list */}
      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Current Superadmins</h2>
        {loading ? (
          <p className="subtle">Loading…</p>
        ) : superadmins.length === 0 ? (
          <p className="subtle">No superadmins found.</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", marginTop: "0.5rem" }}>
            {superadmins.map((sa) => (
              <div key={sa.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "0.6rem 0.85rem", borderRadius: "12px", background: "rgba(56, 189, 248, 0.1)", border: "1px solid rgba(56, 189, 248, 0.3)" }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: "0.9rem" }}>{sa.display_name ?? "—"}</div>
                  <div className="subtle" style={{ fontSize: "0.8rem" }}>{sa.email ?? "—"}</div>
                </div>
                <span className="pill highlight" style={{ fontSize: "0.72rem" }}>Superadmin</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Grant */}
      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Grant Superadmin Access</h2>
        <p className="subtle" style={{ marginBottom: "1rem", fontSize: "0.88rem" }}>
          The user must already have an account.
        </p>
        <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
          <div className="field" style={{ flex: 1, minWidth: "220px", marginBottom: 0 }}>
            <label>Email address</label>
            <input aria-label="Email address"
              className="input"
              type="email"
              placeholder="user@example.com"
              value={grantEmail}
              onChange={(e) => setGrantEmail(e.target.value)}
              disabled={granting}
            />
          </div>
          <button className="button" onClick={() => void handleGrant()} disabled={granting || !grantEmail.trim()} type="button" style={{ marginTop: "auto" }}>
            {granting ? "Granting…" : "Grant access"}
          </button>
        </div>
        {message && <div className={`notice ${message.toLowerCase().includes("error") || message.toLowerCase().includes("fail") ? "warning" : "success"}`} style={{ marginTop: "0.75rem" }}>{message}</div>}
      </div>

      {/* Revoke */}
      <div className="panel" style={{ borderColor: "rgba(244,63,94,0.2)", background: "rgba(244,63,94,0.03)" }}>
        <h2 style={{ marginTop: 0 }}>Revoke Superadmin Access</h2>
        <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
          <div className="field" style={{ flex: 1, minWidth: "220px", marginBottom: 0 }}>
            <label>Email address</label>
            <input aria-label="Email address"
              className="input"
              type="email"
              placeholder="user@example.com"
              value={revokeEmail}
              onChange={(e) => setRevokeEmail(e.target.value)}
              disabled={revoking}
            />
          </div>
          <button className="button danger" onClick={() => void handleRevoke()} disabled={revoking || !revokeEmail.trim()} type="button" style={{ marginTop: "auto" }}>
            {revoking ? "Revoking…" : "Revoke access"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Main shell ────────────────────────────────────────────────────────────────

export function AdminShell({ adminName }: { adminName: string }) {
  return (
    <main className="shell" style={{ paddingTop: "2rem" }}>
      {/* Header */}
      <div className="panel" style={{ marginBottom: "1.5rem" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "1rem" }}>
          <div>
            <span className="eyebrow">Internal</span>
            <h1 className="page-title" style={{ fontSize: "clamp(1.4rem, 4vw, 2rem)", marginTop: "0.3rem", marginBottom: 0 }}>
              IPL Auction — Admin Panel
            </h1>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
            <Link className="button ghost" href="/lobby" style={{ fontSize: "0.85rem" }}>
              ← Back to lobby
            </Link>
            <span className="pill highlight" style={{ fontSize: "0.78rem" }}>Superadmin</span>
            <span className="subtle" style={{ fontSize: "0.85rem" }}>{adminName}</span>
          </div>
        </div>
      </div>

      {/* Sections — each is an inline open/closable drawer */}
      <div style={{ display: "flex", flexDirection: "column", gap: "0.6rem" }}>
        <DrawerSection
          title="Score Sync"
          eyebrow="Match updates & timer"
          accentColor="var(--panel-border)"
        >
          <ScoreSyncTab />
        </DrawerSection>

        <DrawerSection
          title="Player Pool"
          eyebrow="Players of every room"
          accentColor="var(--panel-border)"
        >
          <div className="panel">
            <p className="subtle" style={{ marginTop: 0, marginBottom: "1rem", fontSize: "0.88rem" }}>
              The one player list for the whole app. Every new room starts with the players marked
              &quot;in pool&quot;. Room admins cannot change it.
            </p>
            <PlayerPoolPanel />
          </div>
        </DrawerSection>

        <DrawerSection
          title="Score Correction"
          eyebrow="Correct a player's points"
          accentColor="var(--panel-border)"
        >
          <ScoreCorrectionTab />
        </DrawerSection>

        <DrawerSection
          title="Superadmins"
          eyebrow="Access control"
          accentColor="var(--panel-border)"
        >
          <SuperadminTab />
        </DrawerSection>
      </div>
    </main>
  );
}
