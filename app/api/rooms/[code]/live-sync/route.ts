import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";

import { AppError } from "@/lib/domain/errors";
import { handleRouteError } from "@/lib/server/api";
import { verifyLiveWorkerBearer } from "@/lib/server/live-worker";
import { findRoomByCode, invalidateRoomCache } from "@/lib/server/room";

export const dynamic = "force-dynamic";

/**
 * Webhook called by the Cloudflare Durable Object after committing a sale,
 * pause, resume, or round transition to Postgres so Vercel Redis caches and
 * /room/[code] pages immediately stay in sync.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ code: string }> },
) {
  try {
    if (!verifyLiveWorkerBearer(request)) {
      throw new AppError("Unauthorized.", 401, "UNAUTHORIZED");
    }

    const { code } = await context.params;
    const room = await findRoomByCode(code);

    await invalidateRoomCache(room.id, room.code, {
      quiet: true,
      scope: "all",
      keepWorkerSync: true,
    });
    revalidatePath(`/room/${room.code}`);
    revalidatePath(`/auction/${room.code}`);
    revalidatePath(`/results/${room.code}`);

    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
