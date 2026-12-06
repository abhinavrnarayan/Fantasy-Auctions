/**
 * GET /api/cron/player-stats
 *
 * The daily stats job (vercel.json → crons). Vercel sends
 * "Authorization: Bearer $CRON_SECRET". Without CRON_SECRET set, the route refuses.
 *
 * Fetches newly finished IPL match scorecards, rebuilds the global season stats
 * and copies them into every room, so each team's points follow its players.
 */
import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { runStatsSync } from "@/lib/server/global-stats";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function GET(request: Request) {
  if (!authorized(request)) {
    return NextResponse.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  }
  try {
    const run = await runStatsSync("cron");
    return NextResponse.json({ ok: run.status !== "error", ...run }, { status: run.status === "error" ? 500 : 200 });
  } catch (error) {
    console.error("[cron/player-stats]", error);
    return NextResponse.json({ ok: false, error: "Stats job failed." }, { status: 500 });
  }
}
