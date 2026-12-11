import Link from "next/link";
import { ActionLink } from "@/components/ui/action-link";
import { SiteLogo } from "@/components/site-logo";
import {
  HankoSeal,
  KintsugiCorner,
  KintsugiSeam,
  StoneAccentDots,
  SumiLandscapeWatermark,
} from "@/components/wabi-sabi-ornaments";

import { ImportResultsForm } from "@/components/room/import-results-form";
import { LoadDefaultPlayersPanel } from "@/components/room/load-default-players-panel";
import { MyTeamPanel } from "@/components/room/my-team-panel";
import { ReadinessPanel } from "@/components/room/readiness-panel";
import { RoomInvitePanel } from "@/components/room/room-invite-panel";
import { RoomAuctionExportButton } from "@/components/room/room-auction-export-button";
import { RoomLiveSync } from "@/components/room/room-live-sync";
import { StartAuctionButton } from "@/components/room/start-auction-button";
import { TeamOwnershipPanel } from "@/components/room/team-ownership-panel";
import { CollapsibleSection } from "@/components/room/collapsible-section";
import { DrawerSection } from "@/components/room/drawer-section";
import { SelfCreateTeamForm } from "@/components/room/self-create-team-form";
import { TradePanel } from "@/components/trades/trade-panel";
import { SquadBoard } from "@/components/auction/squad-board";
import { SoldPlayerShowcase } from "@/components/sold-player-showcase";
import { UserAvatar } from "@/components/profile/user-avatar";
import { hasSecretKeyEnv } from "@/lib/config";
import { defaultPlayerPoolCount } from "@/lib/default-player-pool";
import { auctionPhaseLabel } from "@/lib/domain/types";
import { requireSessionUser } from "@/lib/server/auth";
import { getRoomSnapshot } from "@/lib/server/queries";
import { showRoomNotFound } from "@/lib/server/room-page";
import { deriveRoleLabel, formatCurrency, formatCurrencyShort } from "@/lib/utils";

export default async function RoomPage({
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
          <h1 className="page-title">Room setup is not ready</h1>
          <p className="subtle">
            Finish the remaining setup before opening room controls.
          </p>
          <ActionLink className="button" href="/lobby" pendingLabel="Opening…">
            Back to lobby
          </ActionLink>
        </div>
      </main>
    );
  }

  const snapshot = await getRoomSnapshot(code, user).catch(showRoomNotFound);

  if (!snapshot.currentMember) {
    return (
      <main className="shell">
        <div className="panel">
          <h1 className="page-title">Join this room first</h1>
          <p className="subtle">
            Enter this room from the lobby first so your access is ready.
          </p>
          <ActionLink className="button" href="/lobby" pendingLabel="Opening…">
            Back to lobby
          </ActionLink>
        </div>
      </main>
    );
  }

  const soldShowcaseItems = snapshot.squads
    .map((entry) => {
      const player = snapshot.players.find((item) => item.id === entry.playerId);
      const team = snapshot.teams.find((item) => item.id === entry.teamId);
      return {
        id: entry.id,
        playerName: player?.name ?? "Unknown player",
        teamCode: team?.shortCode ?? "?",
        teamName: team?.name ?? null,
        amount: entry.purchasePrice,
        role: player?.role ?? null,
      };
    });

  return (
    <main className="shell">
      <RoomLiveSync roomId={snapshot.room.id} roomCode={snapshot.room.code} />
      <div className="nav">
        <div>
          <div className="brand"><SiteLogo suffix="Room" /></div>
          <div className="subtle" style={{ fontFamily: "var(--font-display)", fontWeight: 600 }}>{snapshot.room.name}</div>
          <div className="subtle mono">{snapshot.room.code}</div>
        </div>
        <div className="link-row">
          {snapshot.currentMember.isAdmin ? (
            <RoomAuctionExportButton
              room={snapshot.room}
              players={snapshot.players}
              squads={snapshot.squads}
              teams={snapshot.teams}
            />
          ) : null}
          <ActionLink className="button ghost" href="/lobby" pendingLabel="Opening…">
            Lobby
          </ActionLink>
          <ActionLink className="button ghost" href="/profile" pendingLabel="Opening…">
            Profile
          </ActionLink>
          <ActionLink className="button secondary" href={`/results/${snapshot.room.code}`} pendingLabel="Opening…">
            Results
          </ActionLink>
          {snapshot.auctionState?.phase !== "WAITING" ? (
            <ActionLink className="button" href={`/auction/${snapshot.room.code}`} pendingLabel="Opening…">
              Open auction
            </ActionLink>
          ) : null}
        </div>
      </div>

      <section className="panel wabi-surface-warm">
        <KintsugiCorner position="top-right" />
        <SumiLandscapeWatermark variant="vessel" />
        <div className="header-row" style={{ position: "relative", zIndex: 1 }}>
          <div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: "0.55rem" }}>
              <HankoSeal variant="vessel" size={24} />
              <span className="eyebrow">Room setup</span>
            </div>
            <h1 className="page-title" style={{ fontSize: "clamp(1.6rem, 6vw, 3.2rem)", marginTop: "0.45rem" }}>
              Get the room ready
            </h1>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "0.9rem" }}>
            <div className="pill-row">
              <span className="pill">{deriveRoleLabel(snapshot.currentMember)}</span>
              <span className="pill highlight">
                {auctionPhaseLabel(snapshot.auctionState?.phase)}
              </span>
            </div>
            <StoneAccentDots />
          </div>
        </div>

        <div style={{ position: "relative", zIndex: 1, marginTop: "0.75rem" }}>
          <KintsugiSeam />
        </div>

        <div className="stats-strip" style={{ marginTop: "0.75rem", position: "relative", zIndex: 1 }}>
          <div className="stat-tile">
            <strong>{formatCurrency(snapshot.room.purse)}</strong>
            Starting purse
          </div>
          <div className="stat-tile">
            <strong>{snapshot.room.squadSize}</strong>
            Squad size
          </div>
          <div className="stat-tile">
            <strong>{snapshot.room.timerSeconds}s</strong>
            Bid timer
          </div>
          <div className="stat-tile">
            <strong>{formatCurrency(snapshot.room.bidIncrement)}</strong>
            Increment
          </div>
        </div>
        {snapshot.auctionState?.phase === "COMPLETED" ? (
          <div className="notice success" style={{ marginTop: "1rem" }}>
            Auction complete. Start auction again whenever you want to reopen the room.
          </div>
        ) : null}
      </section>

      {snapshot.currentMember.isAdmin ? (
        <section className="panel" style={{ marginTop: "1rem" }}>
          <RoomInvitePanel
            roomCode={snapshot.room.code}
            roomName={snapshot.room.name}
          />
        </section>
      ) : null}

      {soldShowcaseItems.length > 0 ? (
        <section className="panel" style={{ marginTop: "1rem" }}>
          <SoldPlayerShowcase
            items={soldShowcaseItems}
            title="Top sold players"
            variant="cards"
          />
        </section>
      ) : null}

      <section className="split" style={{ marginTop: "1rem" }}>
        <div className="grid">
          {snapshot.currentMember.isAdmin ? (
            <>
              {/* Admin My Team — same panel as member view */}
              <div className="panel" style={{ borderColor: "rgba(212, 115, 72, 0.28)", background: "var(--surface-card)" }}>
                <h2 style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                  <span>My Team</span>
                  <span className="eyebrow" style={{ fontSize: "0.65rem" }}>Admin</span>
                </h2>
                {(() => {
                  const myTeam = snapshot.teams.find((t) => t.ownerUserId === user.id);
                  if (myTeam) {
                    return (
                      <MyTeamPanel
                        isAdmin
                        owner={snapshot.members.find((m) => m.userId === user.id) ?? null}
                        phase={snapshot.auctionState?.phase ?? "WAITING"}
                        players={snapshot.players}
                        roomCode={snapshot.room.code}
                        squads={snapshot.squads}
                        team={myTeam}
                      />
                    );
                  }
                // The admin creates a team the same way a member does. Without this,
                // a new room with no member teams has nothing to assign or start.
                return (
                  <>
                    <p className="subtle" style={{ fontSize: "0.9rem" }}>
                      You do not have a team yet. Create one here, or assign one below.
                    </p>
                    <SelfCreateTeamForm roomCode={snapshot.room.code} />
                  </>
                );
              })()}
              </div>
            </>
          ) : (
            <div className="panel">
              <h2>My Team</h2>
              {(() => {
                const myTeam = snapshot.teams.find((t) => t.ownerUserId === user.id);
                if (myTeam) {
                  return (
                    <MyTeamPanel
                      isAdmin={false}
                      owner={snapshot.members.find((m) => m.userId === user.id) ?? null}
                      phase={snapshot.auctionState?.phase ?? "WAITING"}
                      players={snapshot.players}
                      roomCode={snapshot.room.code}
                      squads={snapshot.squads}
                      team={myTeam}
                    />
                  );
                }
                return (
                  <>
                    <p className="subtle">
                      You do not have a team in this room yet. Create one below to get started.
                    </p>
                    <SelfCreateTeamForm roomCode={snapshot.room.code} />
                  </>
                );
              })()}
            </div>
          )}
        </div>

        <div className="grid">
          <div className="panel" style={{ position: "relative", zIndex: 20, overflow: "visible" }}>
            <h2>Auction readiness</h2>
            <ReadinessPanel
              isAdmin={snapshot.currentMember.isAdmin}
              members={snapshot.members}
              phase={snapshot.auctionState?.phase ?? "WAITING"}
              players={snapshot.players}
              roomCode={snapshot.room.code}
              squadSize={snapshot.room.squadSize}
              timerSeconds={snapshot.room.timerSeconds}
              teams={snapshot.teams}
            />
            {snapshot.currentMember.isAdmin &&
            ["WAITING", "COMPLETED"].includes(
              snapshot.auctionState?.phase ?? "WAITING",
            ) ? (
              <div style={{ marginTop: "1rem" }}>
                {snapshot.members.length === 1 ? (
                  <div className="notice" style={{ marginBottom: "0.75rem" }}>
                    Solo mode is ready. You can control all teams yourself.
                  </div>
                ) : null}
                <StartAuctionButton
                  disabled={snapshot.players.length === 0 || snapshot.teams.length === 0}
                  label={
                    (snapshot.auctionState?.phase ?? "WAITING") === "WAITING"
                      ? "Start auction"
                      : "Start auction again"
                  }
                  roomCode={snapshot.room.code}
                />
              </div>
            ) : snapshot.currentMember.isAdmin && snapshot.auctionState?.phase === "ROUND_END" ? (
              <div className="notice" style={{ marginTop: "1rem" }}>
                Status: {auctionPhaseLabel(snapshot.auctionState.phase)}.{" "}
                <Link href={`/auction/${snapshot.room.code}`}>Open auction controls</Link>
                {" "}to continue the next round or complete the auction.
              </div>
            ) : snapshot.auctionState?.phase !== "WAITING" ? (
              <div className="notice" style={{ marginTop: "1rem" }}>
                Status: {auctionPhaseLabel(snapshot.auctionState?.phase)}.{" "}
                <Link href={`/auction/${snapshot.room.code}`}>Open auction</Link>
              </div>
            ) : (
              <div className="notice" style={{ marginTop: "1rem" }}>
                An admin can start the auction once the room is ready.
              </div>
            )}
          </div>

          <div className="panel" style={{ position: "relative", zIndex: 1 }}>
            <h2>Members</h2>
            <div className="member-grid">
              {snapshot.members.map((member) => {
                const ownedTeam = snapshot.teams.find((t) => t.ownerUserId === member.userId) ?? null;
                const memberName = member.displayName ?? member.email ?? "Unnamed member";
                const roleLabel = deriveRoleLabel(member);
                return (
                  <div className="room-card member-card-row" key={member.userId}>
                    <UserAvatar
                      avatarUrl={member.avatarUrl}
                      name={memberName}
                      roleLabel={roleLabel}
                      size={38}
                      teamName={ownedTeam?.name}
                      teamShortCode={ownedTeam?.shortCode}
                      userId={member.userId}
                    />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <strong
                        style={{
                          display: "block",
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {memberName}
                      </strong>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "0.4rem",
                          flexWrap: "wrap",
                          marginTop: "0.2rem",
                        }}
                      >
                        <span className="subtle" style={{ fontSize: "0.8rem" }}>{roleLabel}</span>
                        {ownedTeam ? (
                          <span className="pill highlight" style={{ fontSize: "0.72rem", padding: "0.14rem 0.5rem" }}>
                            {ownedTeam.shortCode} · {ownedTeam.name}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {snapshot.currentMember.isAdmin && (
        <LoadDefaultPlayersPanel
          existingPlayerCount={snapshot.players.length}
          poolCount={defaultPlayerPoolCount}
          roomCode={snapshot.room.code}
        />
      )}

      {snapshot.currentMember.isAdmin && (
        <div style={{ marginTop: "1rem" }}>
          <DrawerSection
            title="Import past results"
            eyebrow="Bulk upload"
            summary={
              <span className="subtle" style={{ fontSize: "0.82rem" }}>
                Upload a completed auction sheet to fill teams, players, and squads in one step.
              </span>
            }
            accentColor="rgba(235, 226, 212, 0.14)"
            width="min(600px, 100vw)"
          >
            <ImportResultsForm roomCode={snapshot.room.code} />
          </DrawerSection>
        </div>
      )}



      {snapshot.currentMember.isAdmin && snapshot.teams.length > 0 ? (
        <div style={{ marginTop: "1rem" }}>
          <DrawerSection
            title="Team squads & player drops"
            eyebrow="Admin rosters"
            summary={
              <span className="subtle" style={{ fontSize: "0.82rem" }}>
                Inspect every team roster ({snapshot.squads.length} signed player
                {snapshot.squads.length !== 1 ? "s" : ""}) and drop players back to the pool.
              </span>
            }
            accentColor="rgba(235, 226, 212, 0.14)"
            width="min(760px, 100vw)"
          >
            <SquadBoard
              currentUserId={snapshot.currentMember.userId}
              isAdmin
              members={snapshot.members}
              phase={snapshot.auctionState?.phase ?? "WAITING"}
              players={snapshot.players}
              roomCode={snapshot.room.code}
              scrollable={false}
              squads={snapshot.squads}
              teams={snapshot.teams}
            />
          </DrawerSection>
        </div>
      ) : null}

      {snapshot.currentMember.isAdmin && snapshot.teams.length > 0 ? (
        <div style={{ marginTop: "1rem" }}>
          <CollapsibleSection title="Team ownership" accentColor="rgba(255, 255, 255, 0.14)">
            <p className="subtle" style={{ marginBottom: "1rem", fontSize: "0.88rem" }}>
              Assign joined room members to teams. Each member can only own one team at a time.
            </p>
            <TeamOwnershipPanel
              members={snapshot.members}
              roomCode={snapshot.room.code}
              teams={snapshot.teams}
            />
          </CollapsibleSection>
        </div>
      ) : null}


{snapshot.teams.length > 1 && (
        <div style={{ marginTop: "1rem" }}>
          <DrawerSection
            title="Player Trading"
            eyebrow="Propose and accept player swaps"
            summary={
              <div className="pill-row" style={{ marginTop: "0.3rem" }}>
                <span className="pill">{snapshot.trades.length} trade{snapshot.trades.length !== 1 ? "s" : ""}</span>
                <span className="pill">{snapshot.trades.filter((t) => t.status === "PENDING").length} pending</span>
              </div>
            }
            accentColor="rgba(235, 226, 212, 0.14)"
            width="min(820px, 100vw)"
          >
            <TradePanel
              currentUserId={snapshot.currentMember.userId}
              isAdmin={snapshot.currentMember.isAdmin}
              members={snapshot.members}
              roomCode={snapshot.room.code}
              squads={snapshot.squads}
              teams={snapshot.teams}
              players={snapshot.players}
              trades={snapshot.trades}
            />
          </DrawerSection>
        </div>
      )}
    </main>
  );
}
