/**
 * PUT /api/rooms/[code]/retentions — save the retained players of a re-auction room (admin).
 * The list replaces every earlier retention. Pick, drag and drop, and the Excel import all use this.
 */
import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { z } from "zod";

import { AppError } from "@/lib/domain/errors";
import { handleRouteError, readJson } from "@/lib/server/api";
import { requireApiUser } from "@/lib/server/auth";
import { notifyWorkerRoomSync } from "@/lib/server/live-worker";
import { checkRetentions, loadRetentionContext, saveRetentions } from "@/lib/server/retention";
import { invalidateRoomCache, requireRoomAdmin } from "@/lib/server/room";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  retentions: z
    .array(z.object({ playerId: z.string().uuid(), teamId: z.string().uuid(), price: z.coerce.number().int().min(0) }))
    .max(600),
});

export async function PUT(request: Request, context: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await context.params;
    const authUser = await requireApiUser();
    const { room } = await requireRoomAdmin(code, authUser.id);
    if (room.retentionLimit < 1) {
      throw new AppError("This is not a re-auction room. Retained players can only be set in a room made with retention.", 400, "NOT_A_REAUCTION_ROOM");
    }
    const { retentions } = await readJson(request, bodySchema);

    const ctx = await loadRetentionContext(room.id, room.retentionLimit);
    const problems = checkRetentions(retentions, ctx);
    if (problems.length) throw new AppError(`${problems.join(" ")} Nothing was changed.`, 400, "RETENTION_INVALID");

    const saved = await saveRetentions(room.id, retentions);

    await notifyWorkerRoomSync(room.id, { force: true });
    await invalidateRoomCache(room.id, room.code, { keepWorkerSync: true });
    revalidatePath(`/room/${room.code}`);
    revalidatePath(`/auction/${room.code}`);
    revalidatePath(`/results/${room.code}`);

    return NextResponse.json({ ok: true, retained: saved.retained });
  } catch (error) {
    return handleRouteError(error);
  }
}
