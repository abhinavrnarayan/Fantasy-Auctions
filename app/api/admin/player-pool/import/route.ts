/**
 * POST /api/admin/player-pool/import
 *
 * Superadmin only. Adds or updates pool players; never deletes.
 *   { source: "cricbuzz", season }   — IPL squads from Cricbuzz (about 11 API calls)
 *   { source: "default" }            — the built-in IPL 2026 list (data/default-player-pool.json)
 *   { source: "file", players: [...] } — rows read from a CSV/XLSX file in the browser
 */
import { NextResponse } from "next/server";
import { z } from "zod";

import { AppError } from "@/lib/domain/errors";
import defaultPool from "@/data/default-player-pool.json";
import { handleRouteError } from "@/lib/server/api";
import { requireSuperAdmin } from "@/lib/server/auth";
import { importCricbuzzSquads, upsertCatalogPlayers } from "@/lib/server/player-pool";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const bodySchema = z.discriminatedUnion("source", [
  z.object({ source: z.literal("cricbuzz"), season: z.string().trim().regex(/^\d{4}$/, "Season must be a year.") }),
  z.object({ source: z.literal("default") }),
  z.object({ source: z.literal("file"), players: z.array(z.record(z.unknown())).min(1).max(2000) }),
]);

export async function POST(request: Request) {
  try {
    await requireSuperAdmin();
    const body = bodySchema.parse(await request.json().catch(() => ({})));

    if (body.source === "cricbuzz") {
      if (!process.env.RAPIDAPI_KEY && !process.env.RAPIDAPI_KEY_2) {
        throw new AppError("RAPIDAPI_KEY is not set on the server.", 400, "API_NOT_CONFIGURED");
      }
      const result = await importCricbuzzSquads(body.season);
      return NextResponse.json({ ok: true, ...result });
    }

    if (body.source === "default") {
      const rows = (defaultPool as Array<{ name: string; role: string; iplTeam: string | null }>).map((p) => ({
        name: p.name,
        role: p.role,
        iplTeam: p.iplTeam,
      }));
      const result = await upsertCatalogPlayers(rows, "default-pool");
      return NextResponse.json({ ok: true, ...result });
    }

    const result = await upsertCatalogPlayers(body.players as never, "file");
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return handleRouteError(error);
  }
}
