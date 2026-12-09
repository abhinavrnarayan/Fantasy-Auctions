import { ActionLink } from "@/components/ui/action-link";
import { SiteLogo } from "@/components/site-logo";
import { KintsugiSeam } from "@/components/wabi-sabi-ornaments";

import { ResultsBoard } from "@/components/results/results-board";
import { ResultsExportBar } from "@/components/results/results-export-bar";
import { hasSecretKeyEnv } from "@/lib/config";
import { requireSessionUser } from "@/lib/server/auth";
import { getLastStatsUpdate } from "@/lib/server/global-stats";
import { getResultsSnapshot } from "@/lib/server/queries";
import { showRoomNotFound } from "@/lib/server/room-page";

export default async function ResultsPage({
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
            Add the Supabase secret key before opening the results view.
          </p>
          <ActionLink className="button" href="/lobby" pendingLabel="Opening…">
            Back to lobby
          </ActionLink>
        </div>
      </main>
    );
  }

  const [snapshot, lastStatsUpdate] = await Promise.all([
    getResultsSnapshot(code, user).catch(showRoomNotFound),
    getLastStatsUpdate().catch(() => null),
  ]);

  if (!snapshot) {
    return (
      <main className="shell">
        <div className="panel">
          <h1 className="page-title">Results unavailable</h1>
          <p className="subtle">
            Join the room first or complete some auction activity before opening
            results.
          </p>
          <ActionLink className="button" href={`/room/${code}`} pendingLabel="Opening…">
            Back to room
          </ActionLink>
        </div>
      </main>
    );
  }

  return (
    <main className="shell">
      <div className="nav">
        <div>
          <div className="brand"><SiteLogo suffix="Results" /></div>
          <div className="subtle" style={{ fontFamily: "var(--font-display)", fontWeight: 600 }}>{snapshot.room.name}</div>
          <div className="subtle mono">{snapshot.room.code}</div>
        </div>
        <div className="link-row">
          <ActionLink className="button ghost" href={`/room/${snapshot.room.code}`} pendingLabel="Opening…">
            Room
          </ActionLink>
          <ActionLink className="button secondary" href={`/auction/${snapshot.room.code}`} pendingLabel="Opening…">
            Auction
          </ActionLink>
        </div>
      </div>
      <div style={{ margin: "0.25rem 0 0.65rem" }}>
        <KintsugiSeam />
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end", padding: "0 0 0.5rem" }}>
        <ResultsExportBar snapshot={snapshot} />
      </div>
      <ResultsBoard snapshot={snapshot} />

      <p className="subtle" style={{ marginTop: "1rem", fontSize: "0.82rem" }}>
        Player points update automatically after each IPL match, for every room.
        {lastStatsUpdate ? ` Last update: ${new Date(lastStatsUpdate).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST.` : ""}
      </p>
    </main>
  );
}
