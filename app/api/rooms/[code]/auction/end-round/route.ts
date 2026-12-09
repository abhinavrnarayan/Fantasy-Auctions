import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";

import { handleRouteError } from "@/lib/server/api";
import { endRound } from "@/lib/server/auction-commands";
import { requireApiUserId } from "@/lib/server/auth";
import { requireRoomAdmin } from "@/lib/server/room";

export async function POST(
  _request: Request,
  context: { params: Promise<{ code: string }> },
) {
  try {
    const { code } = await context.params;
    const userId = await requireApiUserId();
    const { room } = await requireRoomAdmin(code, userId);

    const { body, settled } = await endRound({ room });
    await settled;
    revalidatePath(`/room/${room.code}`);
    revalidatePath(`/results/${room.code}`);

    return NextResponse.json(body);
  } catch (error) {
    return handleRouteError(error);
  }
}
