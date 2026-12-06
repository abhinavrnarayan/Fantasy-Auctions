/**
 * PATCH /api/admin/player-pool/settings — { season?: "2027", cronEnabled?: boolean }
 *
 * Superadmin only. New rooms use the season; the daily stats job uses both.
 */
import { NextResponse } from "next/server";
import { z } from "zod";

import { handleRouteError } from "@/lib/server/api";
import { requireSuperAdmin } from "@/lib/server/auth";
import { updatePoolSettings } from "@/lib/server/player-pool";

export const dynamic = "force-dynamic";

const schema = z.object({
  season: z.string().trim().regex(/^\d{4}$/, "Season must be a year.").optional(),
  cronEnabled: z.boolean().optional(),
});

export async function PATCH(request: Request) {
  try {
    await requireSuperAdmin();
    const patch = schema.parse(await request.json().catch(() => ({})));
    const settings = await updatePoolSettings(patch);
    return NextResponse.json({ ok: true, settings });
  } catch (error) {
    return handleRouteError(error);
  }
}
