/**
 * lib/server/global-stats.ts
 *
 * Global player stats (migration 018).
 *
 *   global_match_results (accepted) ──► one sum per catalog player per season
 *     ──► player_season_stats ──► every lot of that player in every room of the season
 *
 * Squads and team totals read players.stats, so a sold player's points reach the
 * team that bought him in each room. One season pass costs the same for 1 or 100 rooms.
 */
import { revalidatePath } from "next/cache";

import { groupByMatch } from "@/lib/domain/match-identity";
import type { PlayerStats } from "@/lib/domain/scoring";
import { AppError } from "@/lib/domain/errors";
import { getPoolSettings, updatePoolSettings } from "@/lib/server/player-pool";
import { invalidateRoomCache } from "@/lib/server/room";
import {
  aggregateToPlayerStats,
  buildSeasonStatsPayload,
  isShortNameFormat,
  matchesShortName,
  normalizeName,
} from "@/lib/server/score-push";
import { computeMatchPoints, type PlayerMatchStats } from "@/lib/server/webscrape/parser";
import {
  fetchMatchScorecard,
  findIPLSeries,
  isCompletedMatch,
  listSeriesMatches,
} from "@/lib/server/webscrape/rapidapi";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

/** When two sources hold the same match, this one counts (same order as dedupe-accepted). */
const SOURCE_PRIORITY = ["rapidapi", "cricsheet"];
/** Scorecards fetched per run. Bounds the run time and the API quota. */
const MAX_NEW_MATCHES_PER_RUN = 6;

type MatchRow = {
  match_id: string;
  source: string;
  match_date: string | null;
  player_stats: Record<string, PlayerMatchStats> | null;
  calculated_points: Record<string, number> | null;
  accepted_at: string | null;
};

/** One row per physical match: a date can hold two matches, and two sources can hold one. */
export function pickOneRowPerMatch(rows: MatchRow[]): MatchRow[] {
  const byDate = new Map<string, MatchRow[]>();
  for (const row of rows) {
    const key = row.match_date ? String(row.match_date).slice(0, 10) : `id:${row.match_id}`;
    byDate.set(key, [...(byDate.get(key) ?? []), row]);
  }
  const rank = (row: MatchRow) => {
    const index = SOURCE_PRIORITY.indexOf(row.source);
    return index === -1 ? SOURCE_PRIORITY.length : index;
  };
  const chosen: MatchRow[] = [];
  for (const sameDate of byDate.values()) {
    for (const group of groupByMatch(sameDate)) {
      group.sort((a, b) => rank(a) - rank(b) || String(b.accepted_at ?? "").localeCompare(String(a.accepted_at ?? "")));
      chosen.push(group[0]!);
    }
  }
  return chosen;
}

function addStats(target: PlayerStats, extra: PlayerStats) {
  const t = target as Record<string, number | undefined>;
  for (const [key, value] of Object.entries(extra as Record<string, number | undefined>)) {
    if (typeof value === "number") t[key] = (t[key] ?? 0) + value;
  }
}

type CatalogRef = { id: string; name: string; aliases: string[] | null };

/** Stats names → catalog IDs: exact name or alias, then a unique initials match ("V Kohli"). */
export function resolveStatNames(names: string[], catalog: CatalogRef[]) {
  const byKey = new Map<string, Set<string>>();
  for (const player of catalog) {
    for (const name of [player.name, ...(player.aliases ?? [])]) {
      const key = normalizeName(name);
      if (!byKey.has(key)) byKey.set(key, new Set());
      byKey.get(key)!.add(player.id);
    }
  }
  const catalogKeys = catalog.map((player) => ({ id: player.id, key: normalizeName(player.name) }));

  const resolved = new Map<string, string>();
  const unmatched: string[] = [];
  for (const name of names) {
    const key = normalizeName(name);
    const exact = byKey.get(key);
    if (exact?.size === 1) { resolved.set(name, [...exact][0]!); continue; }
    if (!exact && isShortNameFormat(key)) {
      const ids = new Set(catalogKeys.filter((c) => matchesShortName(key, c.key)).map((c) => c.id));
      if (ids.size === 1) { resolved.set(name, [...ids][0]!); continue; }
    }
    unmatched.push(name);
  }
  return { resolved, unmatched };
}

export interface SeasonStatsResult {
  season: string;
  matches: number;
  playersMatched: number;
  lotsUpdated: number;
  roomsUpdated: number;
  unmatched: string[];
}

/**
 * Rebuild a season from all accepted global matches and copy it into every room.
 * Every catalog player gets a full row (zeros when he has not played), so a match
 * that is un-accepted also leaves the rooms.
 */
export async function recomputeSeasonStats(season: string): Promise<SeasonStatsResult> {
  const admin = getSupabaseAdminClient();

  const { data: rows, error } = await admin
    .from("global_match_results")
    .select("match_id, source, match_date, player_stats, calculated_points, accepted_at")
    .eq("season", season)
    .eq("accepted", true);
  if (error) throw new AppError(error.message, 500, "DB_QUERY_FAILED");

  const matches = pickOneRowPerMatch((rows ?? []) as MatchRow[]);
  const byName = aggregateToPlayerStats(matches.map((row) => row.player_stats ?? {}));

  const { data: catalogRows, error: catalogError } = await admin
    .from("player_catalog")
    .select("id, name, aliases");
  if (catalogError) throw new AppError(catalogError.message, 500, "CATALOG_FETCH_FAILED");
  const catalog = (catalogRows ?? []) as CatalogRef[];

  const { resolved, unmatched } = resolveStatNames(Object.keys(byName), catalog);
  const byPlayer = new Map<string, PlayerStats>();
  for (const [name, playerId] of resolved) {
    // Two sources can spell one player two ways in different matches: add them up.
    const total = byPlayer.get(playerId) ?? {};
    addStats(total, byName[name]!);
    byPlayer.set(playerId, total);
  }

  // Superadmin corrections are differences on top of the match totals.
  const { data: adjustments, error: adjustmentError } = await admin
    .from("player_stat_adjustments")
    .select("player_id, delta")
    .eq("season", season);
  if (adjustmentError) throw new AppError(adjustmentError.message, 500, "DB_QUERY_FAILED");
  for (const row of adjustments ?? []) {
    const id = String(row.player_id);
    const total = byPlayer.get(id) ?? {};
    addStats(total, (row.delta ?? {}) as PlayerStats);
    byPlayer.set(id, total);
  }

  const payload = catalog.map((player) => ({
    player_id: player.id,
    stats: buildSeasonStatsPayload({}, byPlayer.get(player.id)),
  }));

  const { error: writeError } = await admin.rpc("write_season_stats", { p_season: season, p_rows: payload });
  if (writeError) throw new AppError(writeError.message, 500, "SEASON_STATS_WRITE_FAILED");

  const { data: changed, error: applyError } = await admin.rpc("apply_season_stats_to_rooms", { p_season: season });
  if (applyError) throw new AppError(applyError.message, 500, "SEASON_STATS_APPLY_FAILED");

  const rooms = (changed ?? []) as Array<{ room_id: string; room_code: string; lots: number }>;
  for (const room of rooms) {
    await invalidateRoomCache(String(room.room_id), String(room.room_code));
    revalidatePath(`/room/${room.room_code}`);
    revalidatePath(`/results/${room.room_code}`);
  }

  return {
    season,
    matches: matches.length,
    playersMatched: byPlayer.size,
    lotsUpdated: rooms.reduce((sum, room) => sum + Number(room.lots), 0),
    roomsUpdated: rooms.length,
    unmatched: unmatched.sort(),
  };
}

/** The scoring fields of a season row (everything buildSeasonStatsPayload writes). */
const SCORING_FIELDS = Object.keys(buildSeasonStatsPayload({}, undefined));

/**
 * Superadmin score correction for one catalog player. `edited` holds the totals the
 * admin wants to see now; the difference to the current totals is stored, so new
 * matches still add on top. Every room of the season follows.
 */
export async function correctSeasonStats(playerId: string, season: string, edited: Record<string, unknown>) {
  const admin = getSupabaseAdminClient();
  const [{ data: current, error: currentError }, { data: existing, error: existingError }] = await Promise.all([
    admin.from("player_season_stats").select("stats").eq("player_id", playerId).eq("season", season).maybeSingle(),
    admin.from("player_stat_adjustments").select("delta").eq("player_id", playerId).eq("season", season).maybeSingle(),
  ]);
  if (currentError || existingError) {
    throw new AppError((currentError ?? existingError)!.message, 500, "DB_QUERY_FAILED");
  }

  const now = (current?.stats ?? {}) as Record<string, unknown>;
  const delta: Record<string, number> = { ...((existing?.delta ?? {}) as Record<string, number>) };
  for (const field of SCORING_FIELDS) {
    if (!(field in edited)) continue;
    const wanted = Number(edited[field]);
    if (!Number.isFinite(wanted)) continue;
    const change = wanted - Number(now[field] ?? 0);
    const next = (delta[field] ?? 0) + change;
    if (next === 0) delete delta[field];
    else delta[field] = next;
  }

  const { error } = await admin.from("player_stat_adjustments").upsert(
    { player_id: playerId, season, delta, updated_at: new Date().toISOString() },
    { onConflict: "player_id,season" },
  );
  if (error) throw new AppError(error.message, 500, "DB_QUERY_FAILED");
  return recomputeSeasonStats(season);
}

// ── The stats job ────────────────────────────────────────────────────────────

export type SyncTrigger = "cron" | "admin";

export interface StatsRun {
  status: "ok" | "skipped" | "error";
  message: string;
  season: string;
  matchesNew: number;
  result: SeasonStatsResult | null;
}

function insideSeason(today: string, start: string | null, end: string | null) {
  if (start && today < start) return false;
  if (end) {
    // Two days after the final, for late scorecards.
    const last = new Date(`${end}T00:00:00Z`);
    last.setUTCDate(last.getUTCDate() + 2);
    if (today > last.toISOString().slice(0, 10)) return false;
  }
  return true;
}

async function recordRun(trigger: SyncTrigger, run: StatsRun, startedAt: string) {
  const admin = getSupabaseAdminClient();
  await admin.from("stats_sync_runs").insert({
    season: run.season,
    trigger,
    status: run.status,
    message: run.message.slice(0, 2000),
    matches_new: run.matchesNew,
    players_matched: run.result?.playersMatched ?? 0,
    lots_updated: run.result?.lotsUpdated ?? 0,
    unmatched: (run.result?.unmatched ?? []).slice(0, 200),
    started_at: startedAt,
    finished_at: new Date().toISOString(),
  });
}

/**
 * Fetch scorecards of newly finished IPL matches from Cricbuzz, accept them, and
 * rebuild the season. Called once a day by the cron job, or by the superadmin.
 */
export async function runStatsSync(trigger: SyncTrigger, today = new Date().toISOString().slice(0, 10)): Promise<StatsRun> {
  const startedAt = new Date().toISOString();
  const settings = await getPoolSettings();
  const season = settings.season;
  const finish = async (run: StatsRun) => {
    await recordRun(trigger, run, startedAt);
    return run;
  };

  if (trigger === "cron" && !settings.cronEnabled) {
    return finish({ status: "skipped", message: "The daily stats job is switched off.", season, matchesNew: 0, result: null });
  }
  if (trigger === "cron" && !insideSeason(today, settings.seasonStart, settings.seasonEnd)) {
    return finish({ status: "skipped", message: `Outside IPL ${season} dates; no API calls made.`, season, matchesNew: 0, result: null });
  }
  if (!process.env.RAPIDAPI_KEY && !process.env.RAPIDAPI_KEY_2) {
    return finish({ status: "error", message: "RAPIDAPI_KEY is not set.", season, matchesNew: 0, result: null });
  }

  try {
    let seriesId = settings.cricbuzzSeriesId;
    if (!seriesId) {
      const series = await findIPLSeries(season);
      seriesId = series.id;
      await updatePoolSettings({ cricbuzzSeriesId: series.id, seasonStart: series.startDate, seasonEnd: series.endDate });
    }

    const admin = getSupabaseAdminClient();
    const { data: stored, error } = await admin
      .from("global_match_results")
      .select("match_id")
      .eq("season", season)
      .eq("source", "rapidapi");
    if (error) throw new Error(error.message);
    const known = new Set((stored ?? []).map((row) => String(row.match_id)));

    const finished = (await listSeriesMatches(seriesId)).filter(isCompletedMatch);
    const fresh = finished.filter((match) => !known.has(String(match.matchInfo?.matchId ?? "")));
    const batch = fresh.slice(0, MAX_NEW_MATCHES_PER_RUN);

    let saved = 0;
    const failures: string[] = [];
    for (const match of batch) {
      try {
        const card = await fetchMatchScorecard(match, season);
        if (Object.keys(card.playerStats).length === 0) throw new Error("empty scorecard");
        const points = Object.fromEntries(
          Object.entries(card.playerStats).map(([name, stats]) => [name, computeMatchPoints(stats)]),
        );
        const now = new Date().toISOString();
        const { error: saveError } = await admin.from("global_match_results").upsert(
          {
            match_id: card.matchId,
            match_date: card.matchDate || null,
            season,
            teams: [card.homeTeam, card.awayTeam],
            source: card.source,
            source_label: card.sourceLabel,
            player_stats: card.playerStats as unknown as Record<string, unknown>,
            calculated_points: points,
            accepted: true,
            accepted_at: now,
            pushed_at: now,
          },
          { onConflict: "match_id,source" },
        );
        if (saveError) throw new Error(saveError.message);
        saved += 1;
      } catch (err) {
        failures.push(`${match.matchInfo?.matchId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const result = saved > 0 || trigger === "admin" ? await recomputeSeasonStats(season) : null;
    const left = fresh.length - batch.length;
    const message = [
      `${finished.length} finished matches on Cricbuzz, ${saved} new saved.`,
      left > 0 ? `${left} more next run.` : "",
      failures.length ? `Failed: ${failures.join("; ")}` : "",
    ].filter(Boolean).join(" ");

    return finish({
      status: failures.length && saved === 0 ? "error" : "ok",
      message,
      season,
      matchesNew: saved,
      result,
    });
  } catch (err) {
    return finish({
      status: "error",
      message: err instanceof Error ? err.message : String(err),
      season,
      matchesNew: 0,
      result: null,
    });
  }
}

export interface LastStatsRun {
  status: string;
  message: string | null;
  trigger: string;
  finishedAt: string | null;
  matchesNew: number;
  lotsUpdated: number;
  unmatched: string[];
}

export async function getRecentStatsRuns(limit = 5): Promise<LastStatsRun[]> {
  const admin = getSupabaseAdminClient();
  const { data } = await admin
    .from("stats_sync_runs")
    .select("status, message, trigger, finished_at, matches_new, lots_updated, unmatched")
    .order("started_at", { ascending: false })
    .limit(limit);
  return (data ?? []).map((row) => ({
    status: String(row.status),
    message: row.message ? String(row.message) : null,
    trigger: String(row.trigger),
    finishedAt: row.finished_at ? String(row.finished_at) : null,
    matchesNew: Number(row.matches_new ?? 0),
    lotsUpdated: Number(row.lots_updated ?? 0),
    unmatched: Array.isArray(row.unmatched) ? row.unmatched.map(String) : [],
  }));
}

/** Last run that changed something, for the room and results screens. */
export async function getLastStatsUpdate(): Promise<string | null> {
  const admin = getSupabaseAdminClient();
  const { data } = await admin
    .from("player_season_stats")
    .select("updated_at")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data?.updated_at ? String(data.updated_at) : null;
}
