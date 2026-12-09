import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";

import { startNextRoundSchema } from "@/lib/domain/schemas";
import { readJson, handleRouteError } from "@/lib/server/api";
import { startNextRound } from "@/lib/server/auction-commands";
import { requireApiUserId } from "@/lib/server/auth";
import { requireRoomAdmin } from "@/lib/server/room";

export async function POST(
  request: Request,
  context: { params: Promise<{ code: string }> },
) {
  try {
    const { code } = await context.params;
    const userId = await requireApiUserId();
    const { room } = await requireRoomAdmin(code, userId);
    const { playerIds } = await readJson(request, startNextRoundSchema);

    const { body, settled } = await startNextRound({ room, playerIds });
    await settled;
    revalidatePath(`/room/${room.code}`);

    return NextResponse.json(body);
  } catch (error) {
    return handleRouteError(error);
  }
}
