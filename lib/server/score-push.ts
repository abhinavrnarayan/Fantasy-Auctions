/**
 * lib/server/score-push.ts
 *
 * Shared score helpers: name matching, season aggregation, and the admin
 * per-room reset. The global season pass lives in lib/server/global-stats.ts.
 */

import { revalidatePath } from "next/cache";

import type { PlayerStats } from "@/lib/domain/scoring";
import { writePlayerStats } from "@/lib/server/bulk-player-stats";
import { invalidateRoomCache } from "@/lib/server/room";
import type { PlayerMatchStats } from "@/lib/server/webscrape/parser";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

// ── Name-mapping helpers ──────────────────────────────────────────────────────

/** Same rule as public.player_name_key() in migration 018. */
export function normalizeName(name: string): string {
  return name.toLowerCase().replace(/\./g, "").replace(/\s+/g, " ").trim();
}

export function isShortNameFormat(normKey: string): boolean {
  const parts = normKey.split(" ");
  return parts.length >= 2 && (parts[0]?.length ?? 0) <= 2;
}

export function matchesShortName(statsNormKey: string, dbNormKey: string): boolean {
  const statParts = statsNormKey.split(" ");
  const dbParts = dbNormKey.split(" ");
  if (statParts.length < 2 || dbParts.length < 2) return false;
  if (statParts[statParts.length - 1] !== dbParts[dbParts.length - 1]) return false;
  const statInitials = statParts.slice(0, -1).join("");
  const dbFirstParts = dbParts.slice(0, -1);
  const checkLength = Math.min(statInitials.length, dbFirstParts.length);
  for (let i = 0; i < checkLength; i += 1) {
    if (statInitials[i] !== dbFirstParts[i]?.[0]) return false;
  }
  return true;
}

// ── Aggregation ───────────────────────────────────────────────────────────────

function dotBallPts(dots: number): number {
  let pts = 0;
  if (dots >= 3) pts += 1;
  if (dots >= 6) pts += 1;
  return pts;
}

export function aggregateToPlayerStats(
  allMatchStats: Array<Record<string, PlayerMatchStats>>,
): Record<string, PlayerStats> {
  const season: Record<string, PlayerStats> = {};

  for (const matchStats of allMatchStats) {
    for (const [playerName, stats] of Object.entries(matchStats)) {
      if (!playerName) continue;

      if (!season[playerName]) {
        season[playerName] = {
          runs: 0, balls_faced: 0, fours: 0, sixes: 0, ducks: 0,
          wickets: 0, balls_bowled: 0, runs_conceded: 0,
          dot_balls: 0, dot_ball_pts: 0, maiden_overs: 0, lbw_bowled_wickets: 0,
          catches: 0, stumpings: 0, run_outs_direct: 0, run_outs_indirect: 0,
          milestone_runs_pts: 0, milestone_wkts_pts: 0,
          sr_pts: 0, economy_pts: 0, catch_bonus_pts: 0,
          lineup_appearances: 0, substitute_appearances: 0, matches_played: 0,
        };
      }

      const t = season[playerName]!;
      t.runs = (t.runs ?? 0) + (stats.runs ?? 0);
      t.balls_faced = (t.balls_faced ?? 0) + (stats.balls_faced ?? 0);
      t.fours = (t.fours ?? 0) + (stats.fours ?? 0);
      t.sixes = (t.sixes ?? 0) + (stats.sixes ?? 0);
      if (stats.dismissed && (stats.runs ?? 0) === 0) t.ducks = (t.ducks ?? 0) + 1;
      t.wickets = (t.wickets ?? 0) + (stats.wickets ?? 0);
      t.balls_bowled = (t.balls_bowled ?? 0) + (stats.balls_bowled ?? 0);
      t.runs_conceded = (t.runs_conceded ?? 0) + (stats.runs_conceded ?? 0);
      t.dot_balls = (t.dot_balls ?? 0) + (stats.dot_balls ?? 0);
      t.dot_ball_pts = (t.dot_ball_pts ?? 0) + (stats.dot_ball_pts ?? dotBallPts(stats.dot_balls ?? 0));
      t.maiden_overs = (t.maiden_overs ?? 0) + (stats.maiden_overs ?? 0);
      t.lbw_bowled_wickets = (t.lbw_bowled_wickets ?? 0) + (stats.lbw_bowled_wickets ?? 0);
      t.catches = (t.catches ?? 0) + (stats.catches ?? 0);
      t.stumpings = (t.stumpings ?? 0) + (stats.stumpings ?? 0);
      // cricsheet identifies direct run-outs; webscrape uses run_outs generically → indirect
      t.run_outs_direct = (t.run_outs_direct ?? 0) + (stats.run_outs ?? 0);
      t.milestone_runs_pts = (t.milestone_runs_pts ?? 0) + (stats.milestone_runs_pts ?? 0);
      t.milestone_wkts_pts = (t.milestone_wkts_pts ?? 0) + (stats.milestone_wkts_pts ?? 0);
      t.sr_pts = (t.sr_pts ?? 0) + (stats.sr_pts ?? 0);
      t.economy_pts = (t.economy_pts ?? 0) + (stats.economy_pts ?? 0);
      t.catch_bonus_pts = (t.catch_bonus_pts ?? 0) + (stats.catch_bonus_pts ?? 0);
      if (stats.appeared) {
        t.lineup_appearances = (t.lineup_appearances ?? 0) + 1;
        t.matches_played = (t.matches_played ?? 0) + 1;
      }
    }
  }

  return season;
}

export function buildSeasonStatsPayload(
  existing: Record<string, unknown>,
  stats?: PlayerStats,
): Record<string, unknown> {
  const src = stats ?? {
    runs: 0, balls_faced: 0, fours: 0, sixes: 0, ducks: 0,
    wickets: 0, balls_bowled: 0, runs_conceded: 0,
    dot_balls: 0, dot_ball_pts: 0, maiden_overs: 0, lbw_bowled_wickets: 0,
    catches: 0, stumpings: 0, run_outs_direct: 0, run_outs_indirect: 0,
    milestone_runs_pts: 0, milestone_wkts_pts: 0,
    sr_pts: 0, economy_pts: 0, catch_bonus_pts: 0,
    lineup_appearances: 0, substitute_appearances: 0, matches_played: 0,
  };

  return {
    ...existing,
    runs: src.runs ?? 0,
    balls_faced: src.balls_faced ?? 0,
    fours: src.fours ?? 0,
    sixes: src.sixes ?? 0,
    ducks: src.ducks ?? 0,
    wickets: src.wickets ?? 0,
    balls_bowled: src.balls_bowled ?? 0,
    runs_conceded: src.runs_conceded ?? 0,
    dot_ball_pts: src.dot_ball_pts ?? 0,
    maiden_overs: src.maiden_overs ?? 0,
    lbw_bowled_wickets: src.lbw_bowled_wickets ?? 0,
    catches: src.catches ?? 0,
    stumpings: src.stumpings ?? 0,
    run_outs_direct: src.run_outs_direct ?? 0,
    run_outs_indirect: src.run_outs_indirect ?? 0,
    milestone_runs_pts: src.milestone_runs_pts ?? 0,
    milestone_wkts_pts: src.milestone_wkts_pts ?? 0,
    sr_pts: src.sr_pts ?? 0,
    economy_pts: src.economy_pts ?? 0,
    catch_bonus_pts: src.catch_bonus_pts ?? 0,
    lineup_appearances: src.lineup_appearances ?? 0,
    substitute_appearances: src.substitute_appearances ?? 0,
    matches_played: src.matches_played ?? 0,
  };
}

// ── Per-room helpers (reset + recalculate) ────────────────────────────────────

/**
 * Zero out all scoring stats for every player in a room.
 * Meta fields (ipl_team, cricsheet_name, etc.) are preserved.
 * Does NOT touch match_results — those remain as the source of truth.
 */
export async function resetRoomStats(
  roomId: string,
  roomCode: string,
): Promise<{ playersReset: number }> {
  const admin = getSupabaseAdminClient();

  const { data: players, error } = await admin
    .from("players")
    .select("id, stats")
    .eq("room_id", roomId);
  if (error) throw new Error(error.message);

  // zeroes all scoring fields, keeps meta fields
  const failed = await writePlayerStats(
    (players ?? []).map((player) => ({
      id: String(player.id),
      stats: buildSeasonStatsPayload((player.stats ?? {}) as Record<string, unknown>, undefined),
    })),
  );
  const count = (players ?? []).length - failed.size;

  await invalidateRoomCache(roomId, roomCode);
  revalidatePath(`/room/${roomCode}`);
  revalidatePath(`/results/${roomCode}`);

  return { playersReset: count };
}

