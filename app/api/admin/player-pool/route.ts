/**
 * GET  /api/admin/player-pool — the global player pool, its settings and the last stats runs
 * POST /api/admin/player-pool — add one player by hand
 *
 * Superadmin only.
 */
import { NextResponse } from "next/server";

import { handleRouteError } from "@/lib/server/api";
import { requireSuperAdmin } from "@/lib/server/auth";
import { getLastStatsUpdate, getRecentStatsRuns } from "@/lib/server/global-stats";
import { createCatalogPlayer, getPoolSettings, listCatalog } from "@/lib/server/player-pool";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireSuperAdmin();
    const [players, settings, runs, lastStatsUpdate] = await Promise.all([
      listCatalog(),
      getPoolSettings(),
      getRecentStatsRuns(),
      getLastStatsUpdate(),
    ]);
    return NextResponse.json({
      ok: true,
      players,
      settings,
      runs,
      lastStatsUpdate,
      cronConfigured: Boolean(process.env.CRON_SECRET),
      apiConfigured: Boolean(process.env.RAPIDAPI_KEY || process.env.RAPIDAPI_KEY_2),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request) {
  try {
    await requireSuperAdmin();
    const body = await request.json().catch(() => ({}));
    const player = await createCatalogPlayer(body);
    return NextResponse.json({ ok: true, player });
  } catch (error) {
    return handleRouteError(error);
  }
}
