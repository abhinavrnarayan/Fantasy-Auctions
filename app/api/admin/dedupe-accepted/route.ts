/**
 * POST /api/admin/dedupe-accepted
 *
 * Global admin only. One-time cleanup + ongoing guard:
 *   1. Scans every room for match_results rows where >1 row is accepted for
 *      the same physical match: same date AND same ID or mostly the same
 *      players (a date can hold two matches).
 *   2. Keeps the source with the highest priority (rapidapi > cricsheet).
 *      Tie-break: latest accepted_at within same priority.
 *   3. Marks the other accepted rows of that match as accepted=false.
 *   4. Does NOT touch player stats. Since migration 018 stats come from
 *      global_match_results (lib/server/global-stats.ts), which already counts
 *      each physical match once. This route only tidies the old per-room rows.
 *   5. Returns a detailed simulation report.
 *
 * Query params:
 *   ?dry=true   — simulate only, make NO database changes (default: false)
 *   ?room=CODE  — limit to a single room code (optional)
 */

import { NextResponse } from "next/server";

import { groupByMatch } from "@/lib/domain/match-identity";
import { handleRouteError } from "@/lib/server/api";
import { requireSuperAdmin } from "@/lib/server/auth";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

// Higher index = lower priority (cricsheet loses to rapidapi)
const SOURCE_PRIORITY_ORDER = ["rapidapi", "cricsheet"];

function sourcePriority(source: string): number {
  const idx = SOURCE_PRIORITY_ORDER.indexOf(source);
  return idx === -1 ? SOURCE_PRIORITY_ORDER.length : idx; // lower = higher priority
}

function pickWinner<T extends { source: string; accepted_at: string | null }>(rows: T[]): T {
  // Primary: source priority (rapidapi > cricsheet)
  // Tie-break within same priority: latest accepted_at
  const sorted = [...rows].sort((a, b) => {
    const pa = sourcePriority(a.source);
    const pb = sourcePriority(b.source);
    if (pa !== pb) return pa - pb;
    const tA = a.accepted_at ? new Date(a.accepted_at).getTime() : 0;
    const tB = b.accepted_at ? new Date(b.accepted_at).getTime() : 0;
    return tB - tA;
  });
  return sorted[0]!;
}

export async function POST(request: Request) {
  try {
    await requireSuperAdmin();
    const admin = getSupabaseAdminClient();
    const { searchParams } = new URL(request.url);
    const dryRun = searchParams.get("dry") === "true";
    const limitRoom = searchParams.get("room") ?? null;

    // 1. Determine which rooms to scan
    const roomQuery = admin.from("rooms").select("id, code");
    const { data: rooms, error: roomsErr } = limitRoom
      ? await roomQuery.eq("code", limitRoom)
      : await roomQuery;

    if (roomsErr) throw new Error(roomsErr.message);
    if (!rooms || rooms.length === 0) {
      return NextResponse.json({ ok: true, dryRun, rooms: [] });
    }

    const report: Array<{
      roomCode: string;
      roomId: string;
      duplicateGroups: number;
      duplicateDetails: Array<{
        matchDate: string;
        acceptedSources: Array<{ match_id: string; source: string; accepted_at: string | null }>;
        winner: string;
        revoked: string[];
      }>;
      totalRevokedRows: number;
      pointsBefore: number;
      pointsAfter: number | null;
      playersRecalculated: number | null;
    }> = [];

    for (const room of rooms) {
      // Fetch all accepted match_results for this room
      const { data: accepted } = await admin
        .from("match_results")
        .select("match_id, source, match_date, accepted_at, calculated_points, player_stats")
        .eq("room_id", room.id)
        .eq("accepted", true)
        .order("match_date", { ascending: true });

      if (!accepted || accepted.length === 0) {
        report.push({
          roomCode: room.code,
          roomId: room.id,
          duplicateGroups: 0,
          duplicateDetails: [],
          totalRevokedRows: 0,
          pointsBefore: 0,
          pointsAfter: 0,
          playersRecalculated: null,
        });
        continue;
      }

      // Compute total points before
      let pointsBefore = 0;
      for (const row of accepted) {
        const pts = row.calculated_points as Record<string, number> | null;
        if (pts && typeof pts === "object") {
          pointsBefore += Object.values(pts).reduce((s: number, v) => s + (typeof v === "number" ? v : 0), 0);
        }
      }

      // Group accepted rows by match_date to find duplicates
      const byDate = new Map<string, Array<{ match_id: string; source: string; accepted_at: string | null; calculated_points: unknown; player_stats: unknown }>>();
      for (const row of accepted) {
        const date = String(row.match_date ?? "unknown");
        if (!byDate.has(date)) byDate.set(date, []);
        byDate.get(date)!.push({
          match_id: String(row.match_id),
          source: String(row.source),
          accepted_at: row.accepted_at ? String(row.accepted_at) : null,
          calculated_points: row.calculated_points,
          player_stats: row.player_stats,
        });
      }

      const duplicateDetails: (typeof report)[number]["duplicateDetails"] = [];
      // Match ID alone is not enough: two sources may share it, and one of them stays.
      const toRevoke: Array<{ match_id: string; source: string }> = [];

      for (const [date, dayRows] of byDate.entries()) {
        for (const rows of groupByMatch(dayRows)) {
          if (rows.length <= 1) continue; // only one row for this match

          const winner = pickWinner(rows);
          const losers = rows.filter((r) => r !== winner);
          toRevoke.push(...losers.map(({ match_id, source }) => ({ match_id, source })));

          duplicateDetails.push({
            matchDate: date,
            acceptedSources: rows.map(({ match_id, source, accepted_at }) => ({ match_id, source, accepted_at })),
            winner: winner.source,
            revoked: losers.map((r) => r.match_id),
          });
        }
      }

      let pointsAfter: number | null = null;
      const playersRecalculated: number | null = null; // stats are global now

      if (!dryRun && toRevoke.length > 0) {
        // Revoke the losers
        for (const { match_id, source } of toRevoke) {
          const { error: revokeError } = await admin
            .from("match_results")
            .update({ accepted: false, accepted_at: null })
            .eq("room_id", room.id)
            .eq("match_id", match_id)
            .eq("source", source);
          if (revokeError) throw new Error(revokeError.message);
        }

        // Recompute points after
        const { data: remaining } = await admin
          .from("match_results")
          .select("calculated_points")
          .eq("room_id", room.id)
          .eq("accepted", true);

        pointsAfter = 0;
        for (const row of remaining ?? []) {
          const pts = row.calculated_points as Record<string, number> | null;
          if (pts && typeof pts === "object") {
            pointsAfter += Object.values(pts).reduce((s: number, v) => s + (typeof v === "number" ? v : 0), 0);
          }
        }
      }

      report.push({
        roomCode: room.code,
        roomId: room.id,
        duplicateGroups: duplicateDetails.length,
        duplicateDetails,
        totalRevokedRows: toRevoke.length,
        pointsBefore,
        pointsAfter,
        playersRecalculated,
      });
    }

    const totalDuplicateGroups = report.reduce((s, r) => s + r.duplicateGroups, 0);
    const totalRevoked = report.reduce((s, r) => s + r.totalRevokedRows, 0);

    return NextResponse.json({
      ok: true,
      dryRun,
      summary: {
        roomsScanned: rooms.length,
        roomsWithDuplicates: report.filter((r) => r.duplicateGroups > 0).length,
        totalDuplicateGroups,
        totalRevokedRows: totalRevoked,
      },
      rooms: report,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
