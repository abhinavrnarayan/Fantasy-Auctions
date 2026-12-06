/**
 * POST /api/admin/player-pool/sync-stats — { mode: "fetch" | "recompute" }
 *
 * Superadmin only.
 *   fetch     — what the daily job does: new Cricbuzz scorecards, then rebuild (uses API calls)
 *   recompute — rebuild the season from stored accepted matches only (no API calls)
 */
import { NextResponse } from "next/server";
import { z } from "zod";

import { handleRouteError } from "@/lib/server/api";
import { requireSuperAdmin } from "@/lib/server/auth";
import { recomputeSeasonStats, runStatsSync } from "@/lib/server/global-stats";
import { getPoolSettings } from "@/lib/server/player-pool";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const schema = z.object({ mode: z.enum(["fetch", "recompute"]).default("recompute") });

export async function POST(request: Request) {
  try {
    await requireSuperAdmin();
    const { mode } = schema.parse(await request.json().catch(() => ({})));
    if (mode === "fetch") {
      const run = await runStatsSync("admin");
      return NextResponse.json({ ok: run.status !== "error", ...run }, { status: run.status === "error" ? 502 : 200 });
    }
    const { season } = await getPoolSettings();
    const result = await recomputeSeasonStats(season);
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    return handleRouteError(error);
  }
}
