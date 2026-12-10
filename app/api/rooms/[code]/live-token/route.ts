import { NextResponse } from "next/server";

import { AppError } from "@/lib/domain/errors";
import { handleRouteError } from "@/lib/server/api";
import { requireApiUserId } from "@/lib/server/auth";
import { getWorkerWsBase, signLiveWorkerToken } from "@/lib/server/live-worker";
import { requireRoomMemberCached } from "@/lib/server/room";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ code: string }> },
) {
  try {
    const wsBase = getWorkerWsBase();
    if (!wsBase) {
      throw new AppError("External live worker is not configured.", 404, "FEATURE_DISABLED");
    }

    const { code } = await context.params;
    const userId = await requireApiUserId();
    const { room, member } = await requireRoomMemberCached(code, userId);

    const token = await signLiveWorkerToken({
      userId,
      roomId: room.id,
      roomCode: room.code,
      isAdmin: member.isAdmin,
      exp: Date.now() + 90_000,
    });

    return NextResponse.json({
      wsUrl: `${wsBase}/rooms/${room.code}/live?token=${encodeURIComponent(token)}`,
      expiresInMs: 90_000,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
