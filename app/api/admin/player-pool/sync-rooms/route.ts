/**
 * POST /api/admin/player-pool/sync-rooms
 *
 * Superadmin only. Pushes the pool to every room: rooms that have not started
 * get missing players as lots; every room gets its lots linked to the pool by
 * name. Nothing is deleted and no sold player changes.
 */
import { NextResponse } from "next/server";

import { handleRouteError } from "@/lib/server/api";
import { requireSuperAdmin } from "@/lib/server/auth";
import { syncAllRoomsFromCatalog } from "@/lib/server/player-pool";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST() {
  try {
    await requireSuperAdmin();
    const result = await syncAllRoomsFromCatalog();
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return handleRouteError(error);
  }
}
