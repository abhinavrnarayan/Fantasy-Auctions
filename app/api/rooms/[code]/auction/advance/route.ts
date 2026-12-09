import { waitUntil } from "@vercel/functions";
import { NextResponse } from "next/server";

import { AppError } from "@/lib/domain/errors";
import { handleRouteError } from "@/lib/server/api";
import { advanceAuction } from "@/lib/server/auction-commands";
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

    // Optional guard: client can tell us which player/version it expected to resolve.
    // If the server has already moved past it (auto-advance raced), treat as a no-op
    // so we don't accidentally resolve the NEW player with zero bids.
    const rawBody = await request.text().catch(() => "");
    let expectedPlayerId: string | undefined;
    let expectedVersion: number | undefined;
    let auto = false;
    if (rawBody.trim()) {
      let parsed: {
        expectedPlayerId?: string;
        expectedVersion?: number;
        auto?: boolean;
      };
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        throw new AppError("Invalid JSON body.", 400, "VALIDATION_ERROR");
      }
      expectedPlayerId = parsed?.expectedPlayerId;
      expectedVersion = parsed?.expectedVersion;
      auto = parsed?.auto === true;
    }

    const { body, settled } = await advanceAuction({
      room,
      isAdmin: member.isAdmin,
      expectedPlayerId,
      expectedVersion,
      auto,
    });
    waitUntil(settled.catch(() => {}));

    return NextResponse.json(body);
  } catch (error) {
    return handleRouteError(error);
  }
}
