import { waitUntil } from "@vercel/functions";
import { NextResponse } from "next/server";

import { skipVoteSchema } from "@/lib/domain/schemas";
import { readJson, handleRouteError } from "@/lib/server/api";
import { voteSkip } from "@/lib/server/auction-commands";
import { requireApiUserId } from "@/lib/server/auth";
import { requireRoomMember } from "@/lib/server/room";

export async function POST(
  request: Request,
  context: { params: Promise<{ code: string }> },
) {
  try {
    const { code } = await context.params;
    const userId = await requireApiUserId();
    const { room, member } = await requireRoomMember(code, userId);
    const input = await readJson(request, skipVoteSchema);

    const { body, settled } = await voteSkip({
      room,
      member,
      userId,
      teamId: input.teamId,
    });
    waitUntil(settled.catch(() => {}));

    return NextResponse.json(body);
  } catch (error) {
    return handleRouteError(error);
  }
}
