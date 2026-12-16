import { NextResponse } from "next/server";

import { handleRouteError } from "@/lib/server/api";
import { requireApiUserId } from "@/lib/server/auth";
import { getAuctionLiveSnapshot } from "@/lib/server/auction-live";
import { fetchSnapshotFromWorker, isLiveWorkerEnabled } from "@/lib/server/live-worker";
import { getAuctionStateOnly, requireRoomMemberCached } from "@/lib/server/room";

export const dynamic = "force-dynamic";

/**
 * `?v=<version>`: the version of the last full snapshot the client applied.
 * When nothing changed, answer from one small query instead of the snapshot.
 * Without `v` the client wants a full snapshot (teams/players/squad can change
 * without a version bump).
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ code: string }> },
) {
  try {
    const { code } = await context.params;
    const userId = await requireApiUserId();
    const { room } = await requireRoomMemberCached(code, userId);
    const knownVersion = Number(new URL(request.url).searchParams.get("v") ?? NaN);

    if (isLiveWorkerEnabled()) {
      const workerSnap = await fetchSnapshotFromWorker(room.id);
      if (workerSnap) {
        if (workerSnap.auctionState.version === knownVersion) {
          return NextResponse.json({ unchanged: true, serverTime: Date.now() });
        }
        return NextResponse.json({
          ...workerSnap,
          roomTimerSeconds: room.timerSeconds,
          serverTime: Date.now(),
        });
      }
    }

    const auctionState = await getAuctionStateOnly(room.id);

    if (!auctionState || auctionState.version === knownVersion) {
      return NextResponse.json({ unchanged: true, serverTime: Date.now() });
    }

    const snapshot = await getAuctionLiveSnapshot(room.id, room.timerSeconds, {
      minVersion: auctionState.version,
    });

    return NextResponse.json(snapshot ?? { serverTime: Date.now() });
  } catch (error) {
    return handleRouteError(error);
  }
}
