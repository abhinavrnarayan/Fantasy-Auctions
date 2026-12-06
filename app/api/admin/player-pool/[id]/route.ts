/**
 * PATCH  /api/admin/player-pool/[id] — edit a pool player
 * DELETE /api/admin/player-pool/[id] — remove a pool player (room lots keep their data)
 *
 * Superadmin only.
 */
import { NextResponse } from "next/server";

import { handleRouteError } from "@/lib/server/api";
import { requireSuperAdmin } from "@/lib/server/auth";
import { deleteCatalogPlayer, updateCatalogPlayer } from "@/lib/server/player-pool";

export const dynamic = "force-dynamic";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireSuperAdmin();
    const { id } = await context.params;
    const body = await request.json().catch(() => ({}));
    const player = await updateCatalogPlayer(id, body);
    return NextResponse.json({ ok: true, player });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireSuperAdmin();
    const { id } = await context.params;
    await deleteCatalogPlayer(id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
