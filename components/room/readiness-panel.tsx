"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";

import type { Player, RoomMember, Team } from "@/lib/domain/types";
import { UserAvatar } from "@/components/profile/user-avatar";
import {
  deriveRoleLabel,
  formatAmountInput,
  formatCurrencyShort,
  parseAmountInput,
  toErrorMessage,
} from "@/lib/utils";

type ReadinessPanelKey = "players" | "teams" | "members" | "available" | "sold" | "unsold" | null;

function ScrollList({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        maxHeight: "290px",
        overflowY: "auto",
        fontSize: "0.86rem",
        display: "grid",
        gap: "0.5rem",
        paddingRight: "0.2rem",
        scrollbarWidth: "thin",
        scrollbarColor: "rgba(212,115,72,0.32) transparent",
      }}
    >
      {children}
    </div>
  );
}

export function ReadinessPanel({
  isAdmin,
  members,
  phase,
  players,
  roomCode,
  squadSize,
  timerSeconds,
  teams,
}: {
  isAdmin: boolean;
  members: RoomMember[];
  phase: string;
  players: Player[];
  roomCode: string;
  squadSize: number;
  timerSeconds: number;
  teams: Team[];
}) {
  const router = useRouter();
  const [pendingPlayerId, setPendingPlayerId] = useState<string | null>(null);
  const [pendingTeamId, setPendingTeamId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openList, setOpenList] = useState<ReadinessPanelKey>(null);
  const [pendingSquadSize, setPendingSquadSize] = useState(false);
  const [pendingTimerSeconds, setPendingTimerSeconds] = useState(false);
  const [squadSizeDraft, setSquadSizeDraft] = useState(String(squadSize));
  const [timerSecondsDraft, setTimerSecondsDraft] = useState(String(timerSeconds));
  const [purseDrafts, setPurseDrafts] = useState<Record<string, string>>(
    Object.fromEntries(teams.map((team) => [team.id, formatAmountInput(team.purseRemaining)])),
  );

  useEffect(() => {
    setSquadSizeDraft(String(squadSize));
  }, [squadSize]);

  useEffect(() => {
    setTimerSecondsDraft(String(timerSeconds));
  }, [timerSeconds]);

  useEffect(() => {
    setPurseDrafts(
      Object.fromEntries(teams.map((team) => [team.id, formatAmountInput(team.purseRemaining)])),
    );
  }, [teams]);

  const availablePlayerList = useMemo(
    () => players.filter((player) => player.status === "AVAILABLE"),
    [players],
  );
  const soldPlayerList = useMemo(
    () => players.filter((player) => player.status === "SOLD"),
    [players],
  );
  const unsoldPlayerList = useMemo(
    () => players.filter((player) => player.status === "UNSOLD"),
    [players],
  );

  async function removePlayer(player: Player) {
    setPendingPlayerId(player.id);
    setError(null);

    try {
      const response = await fetch(`/api/rooms/${roomCode}/players`, {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          playerIds: [player.id],
        }),
      });

      const payload = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(payload.error ?? "Failed to remove player.");
      }

      router.refresh();
    } catch (removeError) {
      setError(toErrorMessage(removeError));
    } finally {
      setPendingPlayerId(null);
    }
  }

  async function updatePurse(teamId: string) {
    setPendingTeamId(teamId);
    setError(null);

    try {
      const purseRemaining = parseAmountInput(purseDrafts[teamId] ?? "");
      const response = await fetch(`/api/rooms/${roomCode}/teams/${teamId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          purseRemaining,
        }),
      });

      const payload = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(payload.error ?? "Failed to update purse.");
      }

      router.refresh();
    } catch (updateError) {
      setError(toErrorMessage(updateError));
    } finally {
      setPendingTeamId(null);
    }
  }

  async function updateSquadSize() {
    setPendingSquadSize(true);
    setError(null);

    try {
      const response = await fetch(`/api/rooms/${roomCode}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          squadSize: Number(squadSizeDraft),
        }),
      });

      const payload = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(payload.error ?? "Failed to update squad size.");
      }

      router.refresh();
    } catch (updateError) {
      setError(toErrorMessage(updateError));
    } finally {
      setPendingSquadSize(false);
    }
  }

  async function updateTimerSeconds() {
    setPendingTimerSeconds(true);
    setError(null);

    try {
      const response = await fetch(`/api/rooms/${roomCode}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          timerSeconds: Number(timerSecondsDraft),
        }),
      });

      const payload = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(payload.error ?? "Failed to update bid timer.");
      }

      router.refresh();
    } catch (updateError) {
      setError(toErrorMessage(updateError));
    } finally {
      setPendingTimerSeconds(false);
    }
  }

  function renderPlayerRow(player: Player, showSaleDetails = false) {
    const soldTeam = teams.find((team) => team.id === player.currentTeamId);

    return (
      <div
        key={player.id}
        style={{
          display: "flex",
          justifyContent: "space-between",
          gap: "0.75rem",
          alignItems: "flex-start",
          fontSize: "0.85rem",
          padding: "0.3rem 0",
          borderBottom: "1px solid var(--border)",
        }}
      >
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontWeight: 600, whiteSpace: "normal", wordBreak: "break-word" }}>
            {player.name} <span className="subtle">({player.role})</span>
          </div>
          {showSaleDetails && soldTeam ? (
            <div className="subtle" style={{ fontSize: "0.75rem", marginTop: "0.15rem" }}>
              {soldTeam.shortCode}
              {player.soldPrice ? ` | ${formatCurrencyShort(player.soldPrice)}` : ""}
            </div>
          ) : null}
        </div>
        {isAdmin ? (
          <button
            aria-label={`Remove ${player.name}`}
            className="button ghost"
            disabled={pendingPlayerId !== null}
            onClick={() => {
              if (!window.confirm(`Remove ${player.name} from this room?`)) return;
              void removePlayer(player);
            }}
            style={{
              minHeight: "30px",
              minWidth: "30px",
              padding: "0.2rem 0.45rem",
              borderRadius: "999px",
              fontSize: "0.85rem",
              flexShrink: 0,
            }}
            type="button"
          >
            {pendingPlayerId === player.id ? "..." : "x"}
          </button>
        ) : null}
      </div>
    );
  }

  function toggleList(key: Exclude<ReadinessPanelKey, null>) {
    setOpenList((current) => (current === key ? null : key));
  }

  const openPlayers =
    openList === "players"
      ? players
      : openList === "available"
        ? availablePlayerList
        : openList === "sold"
          ? soldPlayerList
          : openList === "unsold"
            ? unsoldPlayerList
            : [];

  const openListTitle =
    openList === "players"
      ? `All players (${players.length})`
      : openList === "teams"
        ? `Teams (${teams.length})`
        : openList === "members"
          ? `Members (${members.length})`
          : openList === "available"
            ? `Available players (${availablePlayerList.length})`
            : openList === "sold"
              ? `Sold players (${soldPlayerList.length})`
              : openList === "unsold"
                ? `Unsold players (${unsoldPlayerList.length})`
                : null;

  return (
    <>
      {isAdmin ? (
        <div
          className="panel"
          style={{
            marginBottom: "1rem",
            padding: "0.9rem",
            background: "var(--surface-inset)",
            borderColor: "rgba(212,115,72,0.28)",
          }}
        >
          <div style={{ display: "grid", gap: "0.9rem" }}>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                gap: "0.9rem",
              }}
            >
              <div style={{ display: "grid", gap: "0.45rem" }}>
                <div style={{ fontWeight: 700 }}>Room squad size</div>
                <div className="subtle" style={{ fontSize: "0.8rem" }}>
                  Update the squad limit for the room and sync all teams together.
                </div>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "minmax(0, 1fr) auto",
                    gap: "0.55rem",
                  }}
                >
                  <input
                    className="input"
                    disabled={pendingSquadSize || phase === "LIVE"}
                    min={1}
                    max={40}
                    onChange={(event) => setSquadSizeDraft(event.target.value)}
                    type="number"
                    value={squadSizeDraft}
                  />
                  <button
                    className="button ghost"
                    disabled={pendingSquadSize || phase === "LIVE"}
                    onClick={() => void updateSquadSize()}
                    type="button"
                  >
                    {pendingSquadSize ? "Saving..." : "Save limit"}
                  </button>
                </div>
              </div>

              <div style={{ display: "grid", gap: "0.45rem" }}>
                <div style={{ fontWeight: 700 }}>Bid timer</div>
                <div className="subtle" style={{ fontSize: "0.8rem" }}>
                  Change the bid countdown for the room in seconds.
                </div>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "minmax(0, 1fr) auto",
                    gap: "0.55rem",
                  }}
                >
                  <input
                    className="input"
                    disabled={pendingTimerSeconds || phase === "LIVE"}
                    min={5}
                    max={180}
                    onChange={(event) => setTimerSecondsDraft(event.target.value)}
                    type="number"
                    value={timerSecondsDraft}
                  />
                  <button
                    className="button ghost"
                    disabled={pendingTimerSeconds || phase === "LIVE"}
                    onClick={() => void updateTimerSeconds()}
                    type="button"
                  >
                    {pendingTimerSeconds ? "Saving..." : "Save timer"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <div className="stats-strip">
        <button
          aria-expanded={openList === "players"}
          className="stat-tile"
          onClick={() => toggleList("players")}
          style={{
            cursor: "pointer",
            textAlign: "left",
            color: "inherit",
            borderColor: openList === "players" ? "var(--primary-strong)" : undefined,
          }}
          type="button"
        >
          <strong>{players.length}</strong>
          Total players
          <div className="subtle" style={{ marginTop: "0.35rem", fontSize: "0.78rem" }}>
            {openList === "players" ? "Click to hide list" : "Click to view player list"}
          </div>
        </button>

        <button
          aria-expanded={openList === "teams"}
          className="stat-tile"
          onClick={() => toggleList("teams")}
          style={{
            cursor: "pointer",
            textAlign: "left",
            color: "inherit",
            borderColor: openList === "teams" ? "var(--primary-strong)" : undefined,
          }}
          type="button"
        >
          <strong>{teams.length}</strong>
          Teams
          <div className="subtle" style={{ marginTop: "0.35rem", fontSize: "0.78rem" }}>
            {openList === "teams" ? "Click to hide teams" : "Click to view teams"}
          </div>
        </button>

        <button
          aria-expanded={openList === "members"}
          className="stat-tile"
          onClick={() => toggleList("members")}
          style={{
            cursor: "pointer",
            textAlign: "left",
            color: "inherit",
            borderColor: openList === "members" ? "var(--primary-strong)" : undefined,
          }}
          type="button"
        >
          <strong>{members.length}</strong>
          Members
          <div className="subtle" style={{ marginTop: "0.35rem", fontSize: "0.78rem" }}>
            {openList === "members" ? "Click to hide members" : "Click to view room members"}
          </div>
        </button>
      </div>

      <div className="grid" style={{ marginTop: "0.9rem" }}>
        <div className="pill-row">
          <button
            className={`pill ${openList === "available" ? "highlight" : ""}`}
            onClick={() => toggleList("available")}
            type="button"
          >
            Available: {availablePlayerList.length}
          </button>
          <button
            className={`pill ${openList === "sold" ? "highlight" : ""}`}
            onClick={() => toggleList("sold")}
            type="button"
          >
            Sold: {soldPlayerList.length}
          </button>
          <button
            className={`pill ${openList === "unsold" ? "highlight" : ""}`}
            onClick={() => toggleList("unsold")}
            type="button"
          >
            Unsold: {unsoldPlayerList.length}
          </button>
        </div>

        {openList ? (
          <div
            className="panel"
            style={{
              padding: "0.95rem 1rem",
              background: "var(--surface-inset)",
              borderColor: "rgba(212,115,72,0.3)",
              display: "grid",
              gap: "0.75rem",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "0.75rem",
                paddingBottom: "0.5rem",
                borderBottom: "1px solid var(--border)",
              }}
            >
              <strong style={{ fontSize: "0.92rem" }}>{openListTitle}</strong>
              <button
                className="button ghost"
                onClick={() => setOpenList(null)}
                style={{ minHeight: "30px", padding: "0.2rem 0.65rem", fontSize: "0.78rem" }}
                type="button"
              >
                Close
              </button>
            </div>

            {openList === "teams" ? (
              <ScrollList>
                {teams.length === 0 ? (
                  <div className="subtle">No teams created yet.</div>
                ) : (
                  teams.map((team) => {
                    const owner = team.ownerUserId
                      ? members.find((m) => m.userId === team.ownerUserId) ?? null
                      : null;
                    return (
                      <div
                        key={team.id}
                        style={{
                          borderBottom: "1px solid var(--border)",
                          paddingBottom: "0.6rem",
                          display: "grid",
                          gap: "0.5rem",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: "0.65rem",
                            flexWrap: "wrap",
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "0.5rem",
                              minWidth: 0,
                              flex: "1 1 180px",
                            }}
                          >
                            <UserAvatar
                              avatarUrl={owner?.avatarUrl}
                              name={owner?.displayName ?? owner?.email ?? team.name}
                              roleLabel={owner ? deriveRoleLabel(owner) : undefined}
                              size={26}
                              teamName={team.name}
                              teamShortCode={team.shortCode}
                              userId={owner?.userId ?? team.id}
                            />
                            <span className="user-profile-acronym" style={{ flexShrink: 0 }}>
                              {team.shortCode}
                            </span>
                            <span
                              style={{
                                fontWeight: 600,
                                color: "var(--text)",
                                minWidth: 0,
                                overflowWrap: "anywhere",
                              }}
                            >
                              {team.name}
                            </span>
                          </div>
                          <span
                            style={{
                              color: "var(--secondary)",
                              fontSize: "0.8rem",
                              fontWeight: 700,
                              whiteSpace: "nowrap",
                            }}
                          >
                            {formatCurrencyShort(team.purseRemaining)} left
                          </span>
                        </div>
                        {isAdmin ? (
                          <div
                            style={{
                              display: "grid",
                              gridTemplateColumns: "minmax(0, 1fr) auto",
                              gap: "0.45rem",
                            }}
                          >
                            <input
                              className="input"
                              disabled={pendingTeamId !== null || phase === "LIVE"}
                              inputMode="text"
                              placeholder="50L or 2Cr"
                              onChange={(event) =>
                                setPurseDrafts((current) => ({
                                  ...current,
                                  [team.id]: event.target.value,
                                }))
                              }
                              type="text"
                              value={purseDrafts[team.id] ?? formatAmountInput(team.purseRemaining)}
                            />
                            <button
                              className="button ghost"
                              disabled={pendingTeamId !== null || phase === "LIVE"}
                              onClick={() => void updatePurse(team.id)}
                              type="button"
                            >
                              {pendingTeamId === team.id ? "Saving..." : "Save"}
                            </button>
                          </div>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </ScrollList>
            ) : openList === "members" ? (
              <ScrollList>
                {members.map((member) => {
                  const ownedTeam = teams.find((t) => t.ownerUserId === member.userId) ?? null;
                  const memberName = member.displayName ?? member.email ?? "Unnamed";
                  const roleLabel = deriveRoleLabel(member);
                  return (
                    <div
                      key={member.userId}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        flexWrap: "wrap",
                        borderBottom: "1px solid var(--border)",
                        paddingBottom: "0.45rem",
                        gap: "0.5rem",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", minWidth: 0 }}>
                        <UserAvatar
                          avatarUrl={member.avatarUrl}
                          name={memberName}
                          roleLabel={roleLabel}
                          size={26}
                          teamName={ownedTeam?.name}
                          teamShortCode={ownedTeam?.shortCode}
                          userId={member.userId}
                        />
                        <span style={{ fontWeight: 500, overflowWrap: "anywhere" }}>
                          {memberName}
                        </span>
                        {ownedTeam ? (
                          <span className="user-profile-acronym" style={{ fontSize: "0.68rem", flexShrink: 0 }}>
                            {ownedTeam.shortCode}
                          </span>
                        ) : null}
                      </div>
                      <span className="subtle" style={{ fontSize: "0.8rem", flexShrink: 0 }}>
                        {roleLabel}
                      </span>
                    </div>
                  );
                })}
              </ScrollList>
            ) : (
              <ScrollList>
                {openPlayers.length === 0 ? (
                  <div className="subtle">No players in this list.</div>
                ) : (
                  openPlayers.map((player) =>
                    renderPlayerRow(player, openList === "sold" || (openList === "players" && player.status === "SOLD")),
                  )
                )}
              </ScrollList>
            )}
          </div>
        ) : null}

        <div className="subtle" style={{ fontSize: "0.8rem" }}>
          Click any card or count above to expand the full list.
          {isAdmin ? " Admin can edit purse values and remove players here." : ""}
        </div>
      </div>

      {error ? <div className="notice warning" style={{ marginTop: "1rem" }}>{error}</div> : null}
    </>
  );
}
