import { upgradeWebSocket } from "@vercel/functions";

import { appConfig } from "@/lib/config";
import { AppError } from "@/lib/domain/errors";
import { handleRouteError } from "@/lib/server/api";
import { requireSocketUserId } from "@/lib/server/auth";
import { joinLiveRoom } from "@/lib/server/live-hub";
import { requireRoomMember } from "@/lib/server/room";

export const dynamic = "force-dynamic";
// Vercel closes the socket at this limit. The browser reconnects before it.
export const maxDuration = 300;

// A browser sends cookies with a WebSocket from any site that opens one, and CORS
// does not apply. Only pages of this app may connect.
function assertSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!origin || !URL.canParse(origin) || new URL(origin).host !== host) {
    throw new AppError("Cross-site connections are refused.", 403, "FORBIDDEN");
  }
}

/** The live auction socket: commands in, auction events out. See lib/server/live-hub.ts. */
export async function GET(
  request: Request,
  context: { params: Promise<{ code: string }> },
) {
  try {
    if (!appConfig.liveSocket) {
      throw new AppError("The live socket is switched off.", 404, "FEATURE_DISABLED");
    }
    assertSameOrigin(request);
    const userId = await requireSocketUserId();
    const { code } = await context.params;
    const { room, member } = await requireRoomMember(code, userId);
    // The helper decides whether this request can be upgraded: the host may not
    // pass the Upgrade header on to the route. Commands are small; a next-round
    // player list is the largest.
    return await upgradeWebSocket(
      (ws) => joinLiveRoom(ws, { room, userId, isAdmin: member.isAdmin }),
      {
        maxPayload: 32 * 1024,
      },
    ).catch((error: unknown) => {
      console.warn("[live] not upgraded:", error instanceof Error ? error.message : error);
      return new Response("Expected a WebSocket connection.", { status: 426 });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
