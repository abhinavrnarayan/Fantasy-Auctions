/**
 * POST /api/admin/recalculate-points
 *
 * Superadmin only. Rebuilds the global season stats from all accepted global
 * matches and copies them into every room of that season.
 * Body: { season?: string } — defaults to the player pool season.
 * Stats are global now, so a single room cannot have its own recalculation.
 */
import { NextResponse } from "next/server";

import { handleRouteError } from "@/lib/server/api";
import { requireSuperAdmin } from "@/lib/server/auth";
import { recomputeSeasonStats } from "@/lib/server/global-stats";
import { getPoolSettings } from "@/lib/server/player-pool";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    await requireSuperAdmin();
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const season = typeof body.season === "string" && /^\d{4}$/.test(body.season)
      ? body.season
      : (await getPoolSettings()).season;

    const result = await recomputeSeasonStats(season);

    return NextResponse.json({
      ok: true,
      season,
      roomsRecalculated: result.roomsUpdated,
      playersUpdated: result.lotsUpdated,
      unmatched: result.unmatched,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
