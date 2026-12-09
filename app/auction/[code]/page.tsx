import { ActionLink } from "@/components/ui/action-link";

export const dynamic = "force-dynamic";

import { AuctionRoomClient } from "@/components/auction/auction-room-client";
import { hasSecretKeyEnv } from "@/lib/config";
import { requireSessionUser } from "@/lib/server/auth";
import { getAuctionSnapshot } from "@/lib/server/queries";
import { showRoomNotFound } from "@/lib/server/room-page";

export default async function AuctionPage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const { code } = await params;
  const user = await requireSessionUser();

  if (!hasSecretKeyEnv) {
    return (
      <main className="shell">
        <div className="panel">
          <h1 className="page-title">Configuration required</h1>
          <p className="subtle">
            Add the Supabase secret key before opening the live auction.
          </p>
          <ActionLink className="button" href="/lobby" pendingLabel="Opening…">
            Back to lobby
          </ActionLink>
        </div>
      </main>
    );
  }

  const snapshot = await getAuctionSnapshot(code, user).catch(showRoomNotFound);

  if (!snapshot) {
    return (
      <main className="shell">
        <div className="panel">
          <h1 className="page-title">Auction not ready</h1>
          <p className="subtle">
            Start the room auction from the setup page after players and teams
            have been uploaded.
          </p>
          <ActionLink className="button" href={`/room/${code}`} pendingLabel="Opening…">
            Go to room setup
          </ActionLink>
        </div>
      </main>
    );
  }

  return <AuctionRoomClient serverTime={Date.now()} snapshot={snapshot} />;
}
