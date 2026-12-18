"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ActionLink } from "@/components/ui/action-link";
import { UserAvatar } from "@/components/profile/user-avatar";
import { SiteLogo } from "@/components/site-logo";
import SpotlightCard from "@/components/react-bits/SpotlightCard";
import ElectricBorder from "@/components/react-bits/ElectricBorder";
import BlurText from "@/components/react-bits/BlurText/BlurText";
import ShinyText from "@/components/react-bits/ShinyText";
import StarBorder from "@/components/react-bits/StarBorder";

import {
  AuctionChatPanel,
  type AuctionChatMessage,
} from "@/components/auction/auction-chat-panel";
import type {
  AiAuctionCommand,
  AiAuctionResponse,
  AuctionAssistantContext,
} from "@/components/ai/auction-ai-widget";
import { BidPanel } from "@/components/auction/bid-panel";
import { SquadBoard } from "@/components/auction/squad-board";
import { TimerBar } from "@/components/auction/timer-bar";
import { PlayerLine, PlayerPhoto } from "@/components/room/player-line";
import { SoldPlayerShowcase } from "@/components/sold-player-showcase";
import { TradePanel } from "@/components/trades/trade-panel";
import { connectLiveSocket, type LiveSocket } from "@/lib/client/live-socket";
import { appConfig, hasBrowserSupabaseEnv } from "@/lib/config";
import { AUCTION_READY_EVENT, getAllowedIncrements, getNextBidAmount, MAX_AUCTION_ROUNDS } from "@/lib/domain/auction";
import { buildPlayerStatChips } from "@/lib/domain/career-stats";
import { autoAdvanceDelayMs, mergeAuctionState } from "@/lib/domain/auction-sync";
import {
  ROOM_EVENTS,
  getRoomChannelName,
  type LiveBid,
  type LiveCommand,
  type LiveEvent,
  type LiveSale,
} from "@/lib/domain/realtime";
import { auctionPhaseLabel, type AuctionSnapshot } from "@/lib/domain/types";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { formatCurrencyShort, formatIncrement, toErrorMessage } from "@/lib/utils";

/** The HTTP route of each socket command. */
const COMMAND_PATHS: Record<LiveCommand, string> = {
  bid: "bid",
  skip: "skip-vote",
  advance: "advance",
  pause: "pause",
  resume: "resume",
  endRound: "end-round",
  nextRound: "start-next-round",
};

type ChatMessagePayload = {
  id: string;
  kind: "text" | "emoji";
  userId: string | null;
  userName: string;
  userAvatarUrl?: string | null;
  userTag?: string | null;
  teamName?: string | null;
  teamShortCode?: string | null;
  text: string;
  sentAt: string;
};

type AuctionLivePayload = Pick<
  AuctionSnapshot,
  "auctionState" | "bids" | "players" | "roundInterests" | "squads" | "teams"
> & {
  roomTimerSeconds?: number;
  serverTime?: number;
};

declare global {
  interface Window {
    __SFL_SERVER_DRIFT__?: number;
  }
}

function ensureServerDrift(initialServerTime?: number) {
  if (typeof window === "undefined") return 0;
  if (initialServerTime !== undefined && window.__SFL_SERVER_DRIFT__ === undefined) {
    window.__SFL_SERVER_DRIFT__ = Date.now() - initialServerTime;
  }
  return window.__SFL_SERVER_DRIFT__ ?? 0;
}

function getCorrectedNowMs() {
  if (typeof window === "undefined") return Date.now();
  return Date.now() - ensureServerDrift();
}

function getRemainingSeconds(expiresAt: string | null) {
  if (!expiresAt) return 0;
  const correctedNow = getCorrectedNowMs();
  return Math.max(0, Math.ceil((new Date(expiresAt).getTime() - correctedNow) / 1000));
}

export function AuctionRoomClient({
  snapshot,
  serverTime,
}: {
  snapshot: AuctionSnapshot;
  serverTime?: number;
}) {
  const driftInitRef = useRef<number | undefined>(undefined);
  if (
    typeof window !== "undefined" &&
    serverTime !== undefined &&
    driftInitRef.current !== serverTime
  ) {
    driftInitRef.current = serverTime;
    window.__SFL_SERVER_DRIFT__ = Date.now() - serverTime;
  }
  const router = useRouter();
  const channelRef = useRef<any>(null);
  const autoAdvanceKey = useRef<string | null>(null);
  const [localAuctionState, setLocalAuctionState] = useState(snapshot.auctionState);
  const localAuctionStateRef = useRef(snapshot.auctionState);
  const [localPlayers, setLocalPlayers] = useState(snapshot.players);
  const localPlayersRef = useRef(snapshot.players);
  const [localTeams, setLocalTeams] = useState(snapshot.teams);
  const localTeamsRef = useRef(snapshot.teams);
  const [localSquads, setLocalSquads] = useState(snapshot.squads);
  const [localTrades, setLocalTrades] = useState(snapshot.trades);
  const [localBids, setLocalBids] = useState(snapshot.bids);
  const [localTimerSeconds, setLocalTimerSeconds] = useState(snapshot.room.timerSeconds);

  const [chatMessages, setChatMessages] = useState<AuctionChatMessage[]>([]);
  const [remainingSeconds, setRemainingSeconds] = useState(() => {
    // Seed from initial snapshot using the same rule the timer effect applies.
    if (snapshot.auctionState.phase === "PAUSED") {
      return snapshot.auctionState.pausedRemainingMs != null
        ? Math.max(0, Math.ceil(snapshot.auctionState.pausedRemainingMs / 1000))
        : 0;
    }
    if (snapshot.auctionState.phase === "LIVE" && snapshot.auctionState.expiresAt) {
      return getRemainingSeconds(snapshot.auctionState.expiresAt);
    }
    return 0;
  });
  const [actionError, setActionError] = useState<string | null>(null);
  const [pausePending, setPausePending] = useState(false);
  const [resumePending, setResumePending] = useState(false);
  const [advancePending, setAdvancePending] = useState(false);
  const [endRoundPending, setEndRoundPending] = useState(false);
  const [optimisticPhase, setOptimisticPhase] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [squadOpen, setSquadOpen] = useState(false);
  const [endRoundConfirmOpen, setEndRoundConfirmOpen] = useState(false);
  const [resultOverlay, setResultOverlay] = useState<{
    kind: "SOLD" | "UNSOLD";
    playerName: string;
    teamName?: string;
    price?: number;
  } | null>(null);

  // Player-side bid state (used in bottom bar)
  const [bidTeamId, setBidTeamId] = useState(() => snapshot.teams[0]?.id ?? "");
  const [bidPending, setBidPending] = useState(false);
  const [bidError, setBidError] = useState<string | null>(null);
  const [skipVotePending, setSkipVotePending] = useState(false);
  const [aiHighlightedIncrement, setAiHighlightedIncrement] = useState<number | null>(null);
  const [aiHighlightOpenBid, setAiHighlightOpenBid] = useState(false);

  // ROUND_END â€” player picker for next round
  const [selectedPlayerIds, setSelectedPlayerIds] = useState<string[]>([]);
  const [nextRoundPending, setNextRoundPending] = useState(false);
  const [localRoundInterests, setLocalRoundInterests] = useState(snapshot.roundInterests);
  const [interestDraft, setInterestDraft] = useState<string[]>([]);
  const [interestPending, setInterestPending] = useState(false);
  const [interestSubmitted, setInterestSubmitted] = useState(false);

  const currentPlayer =
    localPlayers.find((p) => p.id === localAuctionState.currentPlayerId) ?? null;
  const currentTeam =
    localTeams.find((t) => t.id === localAuctionState.currentTeamId) ?? null;
  const effectivePhase = optimisticPhase ?? localAuctionState.phase;
  const isAdmin = Boolean(snapshot.currentMember?.isAdmin);
  const isLive = effectivePhase === "LIVE";
  const isPaused = effectivePhase === "PAUSED";
  // Started, everyone is in the room, and the clock waits for the admin's "Start timer".
  const isReady = isPaused && localAuctionState.lastEvent === AUCTION_READY_EVENT;
  const isBiddingOpen = isLive && remainingSeconds > 0;
  const currentBid = localAuctionState.currentBid;
  const allowedIncrements = getAllowedIncrements(currentBid);
  const isFirstBid = currentBid === null;

  const selectedTeam = localTeams.find((t) => t.id === bidTeamId) ?? null;
  const isLeading = selectedTeam?.id === localAuctionState.currentTeamId;
  const recommendedIncrement =
    currentBid !== null
      ? allowedIncrements.find((increment) =>
          selectedTeam ? selectedTeam.purseRemaining >= currentBid + increment : true,
        ) ?? null
      : null;
  const myOwnedTeam = localTeams.find((team) => team.ownerUserId === snapshot.user?.id) ?? null;
  const myOwnedTeamCount = myOwnedTeam
    ? localSquads.filter((entry) => entry.teamId === myOwnedTeam.id).length
    : 0;
  const memberByUserId = useMemo(
    () => new Map((snapshot.members ?? []).map((member) => [member.userId, member])),
    [snapshot.members],
  );
  const teamsWithOwners = useMemo(
    () => localTeams.filter((team) => team.ownerUserId),
    [localTeams],
  );
  const hasAssignedTeams = teamsWithOwners.length > 0;
  const ballotTeamIds = useMemo(
    () => new Set(teamsWithOwners.map((team) => team.id)),
    [teamsWithOwners],
  );
  const showPlayerBidBar = !isAdmin || Boolean(myOwnedTeam);
  const bidBarTeams = myOwnedTeam ? [myOwnedTeam] : localTeams;

  const soldCount = localPlayers.filter((p) => p.status === "SOLD").length;
  const unsoldCount = localPlayers.filter((p) => p.status === "UNSOLD").length;
  const hasAvailablePlayers = localPlayers.some((p) => p.status === "AVAILABLE");
  const nextRound = localAuctionState.currentRound + 1;
  const unsoldPlayers = useMemo(
    () =>
      localPlayers
        .filter((player) => player.status === "UNSOLD")
        .sort((left, right) => left.orderIndex - right.orderIndex),
    [localPlayers],
  );
  const interestForNextRound = localRoundInterests.filter(
    (entry) =>
      entry.round === nextRound &&
      (!hasAssignedTeams || ballotTeamIds.has(entry.teamId)),
  );
  const interestCountByPlayer = new Map<string, number>();
  const submittingTeamIds = new Set<string>();
  for (const entry of interestForNextRound) {
    interestCountByPlayer.set(
      entry.playerId,
      (interestCountByPlayer.get(entry.playerId) ?? 0) + 1,
    );
    if (!hasAssignedTeams || ballotTeamIds.has(entry.teamId)) {
      submittingTeamIds.add(entry.teamId);
    }
  }
  const totalBallotTeams = hasAssignedTeams ? teamsWithOwners.length : 0;
  const submittedBallotCount = submittingTeamIds.size;
  const shouldAdminManuallySelectNextRound = isAdmin && !hasAssignedTeams;
  const auctionPoolPlayers = useMemo(
    () =>
      localPlayers
        .filter(
          (player) =>
            player.status === "AVAILABLE" ||
            player.id === localAuctionState.currentPlayerId,
        )
        .sort((left, right) => left.name.localeCompare(right.name)),
    [localPlayers, localAuctionState.currentPlayerId],
  );
  const currentCard = currentPlayer ? snapshot.playerCards[currentPlayer.id] : undefined;
  const currentCareerChips = useMemo(
    () => buildPlayerStatChips(currentPlayer?.role ?? "", currentCard?.career),
    [currentPlayer?.role, currentCard],
  );

  // The cards come with the page. After a room reset the same players have new room IDs,
  // so an open screen must load the page data again.
  const currentPlayerId = currentPlayer?.id ?? null;
  const cardMissing = currentPlayerId !== null && !currentCard;
  useEffect(() => {
    if (cardMissing) router.refresh();
  }, [cardMissing, currentPlayerId, router]);

  useEffect(() => {
    document.body.dataset.auction = "on";
    return () => {
      delete document.body.dataset.auction;
    };
  }, []);

  useEffect(() => {
    setLocalTimerSeconds(snapshot.room.timerSeconds);

    if (snapshot.auctionState.version < localAuctionStateRef.current.version) {
      return;
    }

    setLocalBids(snapshot.bids);
    setLocalRoundInterests(snapshot.roundInterests);
    setLocalAuctionState(snapshot.auctionState);
    localAuctionStateRef.current = snapshot.auctionState;
    setLocalPlayers(snapshot.players);
    localPlayersRef.current = snapshot.players;
    setLocalTeams(snapshot.teams);
    localTeamsRef.current = snapshot.teams;
    setLocalSquads(snapshot.squads);
    setLocalTrades(snapshot.trades);
  }, [snapshot]);

  useEffect(() => {
    localAuctionStateRef.current = localAuctionState;
  }, [localAuctionState]);

  useEffect(() => {
    if (myOwnedTeam && bidTeamId !== myOwnedTeam.id) {
      setBidTeamId(myOwnedTeam.id);
      return;
    }

    if (!myOwnedTeam && !localTeams.some((team) => team.id === bidTeamId)) {
      setBidTeamId(localTeams[0]?.id ?? "");
    }
  }, [bidTeamId, localTeams, myOwnedTeam]);

  useEffect(() => {
    setAiHighlightedIncrement(null);
    setAiHighlightOpenBid(false);
  }, [currentBid, localAuctionState.currentPlayerId, localAuctionState.version]);

  useEffect(() => {
    if (optimisticPhase && localAuctionState.phase === optimisticPhase) {
      setOptimisticPhase(null);
    }
  }, [optimisticPhase, localAuctionState.phase, localAuctionState.version]);


  const tradeRefreshTimeoutRef = useRef<number | null>(null);
  const fullSyncTimeoutRef = useRef<number | null>(null);
  const overlayTimeoutRef = useRef<number | null>(null);
  // Version of the last FULL snapshot applied. The poll sends this (not the
  // local state's version, which broadcasts move ahead of players/teams).
  const syncedVersionRef = useRef<number | null>(null);
  const syncRef = useRef({ busy: false, again: false, full: false });
  const realtimeUpRef = useRef(false);
  const [advanceRetry, setAdvanceRetry] = useState(0);
  const liveRef = useRef<LiveSocket | null>(null);
  const [liveOpen, setLiveOpen] = useState(false);
  const liveOpenRef = useRef(false);
  const [hiddenAway, setHiddenAway] = useState(false);

  const refreshTrades = useCallback(() => {
    if (tradeRefreshTimeoutRef.current !== null) return;
    tradeRefreshTimeoutRef.current = window.setTimeout(async () => {
      tradeRefreshTimeoutRef.current = null;
      try {
        const res = await fetch(`/api/rooms/${snapshot.room.code}/trades`, {
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = (await res.json()) as { trades?: AuctionSnapshot["trades"] };
        if (Array.isArray(data.trades)) {
          setLocalTrades(data.trades);
        }
      } catch {
        // Ignore transient network errors; next trade event or reload updates.
      }
    }, 250);
  }, [snapshot.room.code]);

  const showResult = useCallback((result: NonNullable<typeof resultOverlay>) => {
    if (overlayTimeoutRef.current !== null) window.clearTimeout(overlayTimeoutRef.current);
    setResultOverlay(result);
    overlayTimeoutRef.current = window.setTimeout(() => setResultOverlay(null), 2500);
  }, []);

  const applyAuctionLivePayload = useCallback((payload: AuctionLivePayload) => {
    if (typeof payload.roomTimerSeconds === "number") {
      setLocalTimerSeconds(payload.roomTimerSeconds);
    }

    // A snapshot older than what we show is ignored as a whole, not just its
    // auction state; otherwise it would roll purses and squads back.
    if (payload.auctionState.version < localAuctionStateRef.current.version) return;
    syncedVersionRef.current = payload.auctionState.version;

    localAuctionStateRef.current = payload.auctionState;
    setLocalAuctionState((curr) => mergeAuctionState(curr, payload.auctionState));
    setLocalPlayers(payload.players);
    localPlayersRef.current = payload.players;
    setLocalTeams(payload.teams);
    localTeamsRef.current = payload.teams;
    setLocalSquads(payload.squads);
    setLocalBids(payload.bids);
    setLocalRoundInterests(payload.roundInterests);
  }, []);

  const syncNow = useCallback(
    async (full: boolean) => {
      const sync = syncRef.current;
      sync.full = sync.full || full;
      if (sync.busy) {
        sync.again = true;
        return;
      }
      sync.busy = true;
      try {
        do {
          sync.again = false;
          const version = sync.full ? null : syncedVersionRef.current;
          sync.full = false;
          try {
            const response = await fetch(
              `/api/rooms/${snapshot.room.code}/auction/state${version === null ? "" : `?v=${version}`}`,
              { cache: "no-store" },
            );
            if (!response.ok) continue;
            const payload = (await response.json()) as Partial<AuctionLivePayload>;
            if (payload.serverTime) {
              window.__SFL_SERVER_DRIFT__ = Date.now() - payload.serverTime;
            }
            if (payload.auctionState) {
              applyAuctionLivePayload(payload as AuctionLivePayload);
            }
          } catch {
            // Offline or aborted; the next tick tries again.
          }
        } while (sync.again);
      } finally {
        sync.busy = false;
      }
    },
    [applyAuctionLivePayload, snapshot.room.code],
  );

  // Several table events arrive for one sale; fetch once.
  const requestFullSync = useCallback(() => {
    if (fullSyncTimeoutRef.current !== null) return;
    fullSyncTimeoutRef.current = window.setTimeout(() => {
      fullSyncTimeoutRef.current = null;
      void syncNow(true);
    }, 250);
  }, [syncNow]);

  // Realtime is the primary channel; this poll is the safety net. A version
  // check is one small query, a full snapshot is sent only when needed.
  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    let ticks = 0;

    const tick = async () => {
      if (!document.hidden) {
        ticks += 1;
        // Occasionally take a full snapshot when not on the live socket, for changes that do not
        // bump the version (purse edits, renames) in case an event was missed.
        // Between rounds with neither channel open, every tick is full: a ballot does not
        // bump the version, so a version check would hide it for up to 8 ticks (64 s).
        const ballotsByPollOnly =
          localAuctionStateRef.current.phase === "ROUND_END" && !liveOpenRef.current && !realtimeUpRef.current;
        await syncNow(ballotsByPollOnly || (!liveOpenRef.current && ticks % (realtimeUpRef.current ? 15 : 8) === 0));
      }
      if (stopped) return;
      const live = localAuctionStateRef.current.phase === "LIVE";
      // With the live socket or Supabase Realtime open, changes arrive by themselves; poll as a backstop.
      timer = window.setTimeout(
        tick,
        liveOpen ? 15000 : !live ? 8000 : realtimeUpRef.current ? 8000 : 1500,
      );
    };

    const onVisible = () => {
      if (!document.hidden) void syncNow(true);
    };

    void tick();
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [liveOpen, syncNow]);

  useEffect(
    () => () => {
      for (const ref of [tradeRefreshTimeoutRef, fullSyncTimeoutRef, overlayTimeoutRef]) {
        if (ref.current !== null) window.clearTimeout(ref.current);
        ref.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    const locked = chatOpen || squadOpen;
    document.body.classList.toggle("drawer-scroll-locked", locked);
    return () => {
      document.body.classList.remove("drawer-scroll-locked");
    };
  }, [chatOpen, squadOpen]);

  useEffect(() => {
    if (!chatOpen && !squadOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // A dialog on top of the drawer takes the key first.
      if (event.key !== "Escape" || document.querySelector('[aria-modal="true"]')) return;
      setChatOpen(false);
      setSquadOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [chatOpen, squadOpen]);

  // Timer — single source of truth.
  // remainingSeconds is a PURE DERIVATION of (phase, expiresAt, pausedRemainingMs):
  //   LIVE  → ceil((expiresAt - now) / 1000), ticks while interval runs
  //   PAUSED → ceil(pausedRemainingMs / 1000), frozen
  //   anything else → 0
  // Every state change recomputes from scratch. No scattered setRemainingSeconds
  // calls elsewhere — they would just fight this effect.
  useEffect(() => {
    const phase = optimisticPhase ?? localAuctionState.phase;

    const compute = () => {
      if (phase === "PAUSED") {
        return localAuctionState.pausedRemainingMs != null
          ? Math.max(0, Math.ceil(localAuctionState.pausedRemainingMs / 1000))
          : 0;
      }
      if (phase === "LIVE" && localAuctionState.expiresAt) {
        return getRemainingSeconds(localAuctionState.expiresAt);
      }
      return 0;
    };

    setRemainingSeconds(compute());

    if (phase !== "LIVE" || !localAuctionState.expiresAt) {
      return;
    }

    const interval = window.setInterval(() => {
      setRemainingSeconds(compute());
    }, 500);

    return () => window.clearInterval(interval);
  }, [
    optimisticPhase,
    localAuctionState.phase,
    localAuctionState.expiresAt,
    localAuctionState.pausedRemainingMs,
  ]);

  // A bid made on another screen, heard over Supabase broadcast or the live socket.
  const applyRemoteBid = useCallback(
    (next: LiveBid) => {
      const known = localAuctionStateRef.current;
      // A jump over a version means an update in between was missed.
      if (next.version > known.version + 1) requestFullSync();
      const patch = {
        currentBid: next.amount,
        currentTeamId: next.teamId,
        expiresAt: next.expiresAt,
        version: next.version,
        lastEvent: "NEW_BID",
      };
      localAuctionStateRef.current = mergeAuctionState(known, patch);
      setLocalTimerSeconds(next.timerSeconds);
      setLocalAuctionState((curr) => mergeAuctionState(curr, patch));
      setLocalBids((curr) => [
        {
          id: `broadcast-bid-${next.version}-${next.teamId}`,
          roomId: snapshot.room.id,
          playerId: next.playerId,
          teamId: next.teamId,
          amount: next.amount,
          createdAt: new Date().toISOString(),
          createdBy: "broadcast",
        },
        ...curr.filter(
          (item) =>
            !(item.playerId === next.playerId && item.teamId === next.teamId && item.amount === next.amount),
        ),
      ]);
    },
    [requestFullSync, snapshot.room.id],
  );

  const applyRemoteSale = useCallback(
    (next: LiveSale) => {
      // The realtime row, a poll or the other transport may have delivered this
      // transition first. Patch lists only once, or the purse is deducted twice.
      const prevVersion = localAuctionStateRef.current.version;
      const isNews = next.version > prevVersion;
      // Recorded at once: a second copy can arrive before React renders.
      if (isNews) {
        localAuctionStateRef.current = { ...localAuctionStateRef.current, version: next.version };
      }
      // On live-to-live contiguous transitions with an open WebSocket, the sale payload
      // already has the new price/team/player — avoid a 10-client /auction/state stampede.
      if (!liveOpenRef.current || next.phase !== "LIVE" || next.version > prevVersion + 2) {
        requestFullSync();
      } else if (isNews) {
        syncedVersionRef.current = next.version;
      }
      if (isNews && next.previousPlayerId) {
        setLocalPlayers((curr) =>
          curr.map((player) =>
            player.id === next.previousPlayerId
              ? {
                  ...player,
                  status: next.previousPlayerStatus ?? player.status,
                  currentTeamId:
                    next.previousPlayerStatus === "SOLD" ? next.winningTeamId : null,
                  soldPrice: next.previousPlayerStatus === "SOLD" ? next.winningBid : null,
                  statusChangedAt: new Date().toISOString(),
                }
              : player,
          ),
        );
      }
      if (
        isNews &&
        next.previousPlayerStatus === "SOLD" &&
        next.winningTeamId &&
        next.previousPlayerId &&
        next.winningBid !== null
      ) {
        const winningTeamId = next.winningTeamId;
        const previousPlayerId = next.previousPlayerId;
        const winningBid = next.winningBid;
        setLocalTeams((curr) =>
          curr.map((team) =>
            team.id === winningTeamId
              ? { ...team, purseRemaining: team.purseRemaining - winningBid }
              : team,
          ),
        );
        setLocalSquads((curr) => [
          {
            id: `broadcast-squad-${next.version}-${previousPlayerId}`,
            roomId: snapshot.room.id,
            teamId: winningTeamId,
            playerId: previousPlayerId,
            purchasePrice: winningBid,
            acquiredInRound: next.round,
            createdAt: new Date().toISOString(),
          },
          ...curr.filter((item) => item.playerId !== previousPlayerId),
        ]);
      }
      setLocalAuctionState((curr) =>
        next.version <= curr.version
          ? curr
          : mergeAuctionState(curr, {
              phase: next.phase as typeof curr.phase,
              currentRound: next.round,
              currentPlayerId: next.playerId,
              currentBid: null,
              currentTeamId: null,
              expiresAt: next.expiresAt,
              pausedRemainingMs: null,
              skipVoteTeamIds: [],
              version: next.version,
            }),
      );

      // Show SOLD/UNSOLD overlay directly from the event payload —
      // this is reliable for ALL clients, including members who didn't place the bid.
      if (next.previousPlayerId && next.previousPlayerStatus) {
        const prevPlayerName =
          localPlayersRef.current.find((p) => p.id === next.previousPlayerId)?.name ??
          "Player";
        const winningTeamName = next.winningTeamId
          ? localTeamsRef.current.find((t) => t.id === next.winningTeamId)?.name
          : undefined;
        showResult({
          kind: next.previousPlayerStatus,
          playerName: prevPlayerName,
          teamName: next.previousPlayerStatus === "SOLD" ? winningTeamName : undefined,
          price: next.previousPlayerStatus === "SOLD" && next.winningBid !== null ? next.winningBid : undefined,
        });
      }
    },
    [requestFullSync, showResult, snapshot.room.id],
  );

  const applyLiveEvent = useCallback(
    (event: LiveEvent) => {
      if (event.type === "bid") applyRemoteBid(event.bid);
      else if (event.type === "sale") applyRemoteSale(event.sale);
      else if (event.type === "state") {
        localAuctionStateRef.current = mergeAuctionState(localAuctionStateRef.current, event.state);
        setLocalAuctionState((curr) => mergeAuctionState(curr, event.state));
        if (event.resync) requestFullSync();
      } else requestFullSync();
    },
    [applyRemoteBid, applyRemoteSale, requestFullSync],
  );

  // A tab hidden for a minute gives up its socket; an open one costs server time.
  useEffect(() => {
    if (!appConfig.liveSocket) return;
    let timer: number | undefined;
    const onVisibility = () => {
      window.clearTimeout(timer);
      if (document.hidden) timer = window.setTimeout(() => setHiddenAway(true), 60_000);
      else setHiddenAway(false);
    };
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // The socket is open only while there is something live to follow.
  const wantsSocket =
    Boolean(appConfig.liveSocket) &&
    !hiddenAway &&
    ["LIVE", "PAUSED", "ROUND_END"].includes(localAuctionState.phase);

  useEffect(() => {
    if (!wantsSocket) return;
    const usesExternalWorker = Boolean(appConfig.liveSocketUrl);
    const scheme = window.location.protocol === "https:" ? "wss" : "ws";
    const socket = connectLiveSocket({
      url: usesExternalWorker
        ? async () => {
            const res = await fetch(`/api/rooms/${snapshot.room.code}/live-token`, {
              cache: "no-store",
            });
            if (!res.ok) throw new Error("Failed to authorize live socket.");
            const data = (await res.json()) as { wsUrl: string };
            return data.wsUrl;
          }
        : `${scheme}://${window.location.host}/api/rooms/${snapshot.room.code}/live`,
      rotateMs: usesExternalWorker ? 0 : undefined,
      // Refreshes an expiring sign-in cookie; the socket route cannot do it.
      beforeConnect: async () => {
        if (hasBrowserSupabaseEnv) await getSupabaseBrowserClient().auth.getSession();
      },
      onReady: (liveSnapshot, serverTime) => {
        window.__SFL_SERVER_DRIFT__ = Date.now() - serverTime;
        if (liveSnapshot) applyAuctionLivePayload(liveSnapshot as AuctionLivePayload);
      },
      onEvent: applyLiveEvent,
      onOpenChange: (open) => {
        liveOpenRef.current = open;
        setLiveOpen(open);
      },
    });
    liveRef.current = socket;
    return () => {
      liveRef.current = null;
      socket.close();
    };
  }, [applyAuctionLivePayload, applyLiveEvent, snapshot.room.code, wantsSocket]);

  /** Over the live socket when it is ready, else the HTTP route. Same replies. */
  async function sendCommand(command: LiveCommand, body?: unknown) {
    const live = liveRef.current?.send(command, body);
    if (live) {
      const reply = await live;
      if (reply.status !== 0) {
        return { ok: reply.status === 200, status: reply.status, payload: reply.body as unknown };
      }
      // No reply: the action may or may not have happened. Read the truth,
      // and fall back to HTTP automatically for control/skip/round commands.
      requestFullSync();
      if (command === "bid") {
        return { ok: false, status: 0, payload: reply.body as unknown };
      }
    }
    const response = await fetch(`/api/rooms/${snapshot.room.code}/auction/${COMMAND_PATHS[command]}`, {
      method: "POST",
      ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    const payload: unknown = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, payload };
  }

  // Realtime subscription
  useEffect(() => {
    if (!hasBrowserSupabaseEnv) return;

    const supabase = getSupabaseBrowserClient();
    const channel = supabase
      .channel(getRoomChannelName(snapshot.room.code), {
        config: {
          // self:false: every sender already applies its own change from the
          // HTTP response.
          broadcast: { ack: true, self: false },
        },
      })
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "auction_state", filter: `room_id=eq.${snapshot.room.id}` },
        (dbPayload) => {
          const newDoc = dbPayload.new as any;
          if (!newDoc || !newDoc.version) return;

          const lastEvent = newDoc.last_event as string | null;

          // Single source of truth: update localAuctionState and let the timer
          // useEffect derive remainingSeconds from (phase, expiresAt, pausedRemainingMs).
          setLocalAuctionState((curr) => {
            if (newDoc.version < curr.version) return curr; // protect optimistic local state
            const next = mergeAuctionState(curr, {
              skipVoteTeamIds: newDoc.skip_vote_team_ids ?? curr.skipVoteTeamIds,
              phase: newDoc.phase ?? curr.phase,
              expiresAt: newDoc.expires_at !== undefined ? newDoc.expires_at : curr.expiresAt,
              currentBid: newDoc.current_bid !== undefined ? newDoc.current_bid : curr.currentBid,
              currentRound: newDoc.current_round ?? curr.currentRound,
              version: newDoc.version,
              lastEvent: lastEvent ?? curr.lastEvent,
              currentPlayerId: newDoc.current_player_id !== undefined ? newDoc.current_player_id : curr.currentPlayerId,
              currentTeamId: newDoc.current_team_id !== undefined ? newDoc.current_team_id : curr.currentTeamId,
              pausedRemainingMs: newDoc.paused_remaining_ms !== undefined ? newDoc.paused_remaining_ms : curr.pausedRemainingMs,
            });
            localAuctionStateRef.current = next;
            return next;
          });
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "players", filter: `room_id=eq.${snapshot.room.id}` },
        () => {
          if (!liveOpenRef.current) requestFullSync();
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "teams", filter: `room_id=eq.${snapshot.room.id}` },
        () => {
          if (!liveOpenRef.current) requestFullSync();
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "squad", filter: `room_id=eq.${snapshot.room.id}` },
        () => {
          if (!liveOpenRef.current) requestFullSync();
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "trades", filter: `room_id=eq.${snapshot.room.id}` },
        () => refreshTrades(),
      )
      .on("broadcast", { event: ROOM_EVENTS.chatMessage }, ({ payload }) => {
        const message = payload as ChatMessagePayload;
        const member = message.userId ? memberByUserId.get(message.userId) : undefined;
        const senderTeam = message.userId
          ? localTeamsRef.current.find((t) => t.ownerUserId === message.userId)
          : undefined;
        setChatMessages((curr) => {
          if (curr.some((entry) => entry.id === message.id)) {
            return curr;
          }
          return [
            ...curr,
            {
              id: message.id,
              kind: message.kind,
              userId: message.userId,
              userName: message.userName,
              userAvatarUrl: message.userAvatarUrl ?? member?.avatarUrl ?? null,
              userTag: message.userTag,
              teamName: message.teamName ?? senderTeam?.name ?? null,
              teamShortCode: message.teamShortCode ?? senderTeam?.shortCode ?? null,
              text: message.text,
              sentAt: message.sentAt,
              isOwn: message.userId !== null && message.userId === snapshot.user?.id,
            },
          ].slice(-50);
        });
      })
      .on("broadcast", { event: ROOM_EVENTS.newBid }, ({ payload }) =>
        applyRemoteBid(payload as LiveBid),
      )
      .on("broadcast", { event: "AUCTION_ADVANCED" }, ({ payload }) =>
        applyRemoteSale(payload as LiveSale),
      )
      .on("broadcast", { event: "AUCTION_STATE_PATCH" }, ({ payload }) => {
        const patch = payload as Partial<AuctionSnapshot["auctionState"]> & { version?: number };
        if (typeof patch?.version !== "number") return;
        const next = mergeAuctionState(localAuctionStateRef.current, {
          ...patch,
          version: patch.version,
        });
        localAuctionStateRef.current = next;
        setLocalAuctionState((curr) => mergeAuctionState(curr, { ...patch, version: patch.version }));
      })
      .on("broadcast", { event: "REFRESH_ROOM" }, () => requestFullSync())
      .on("broadcast", { event: "TRADES_CHANGED" }, () => refreshTrades())
      .subscribe((status) => {
        realtimeUpRef.current = status === "SUBSCRIBED";
        if (status === "SUBSCRIBED") requestFullSync();
      });

    channelRef.current = channel;

    return () => {
      channelRef.current = null;
      realtimeUpRef.current = false;
      void supabase.removeChannel(channel);
    };
  }, [applyRemoteBid, applyRemoteSale, memberByUserId, refreshTrades, requestFullSync, snapshot.room.code, snapshot.room.id, snapshot.user?.id]);

  // Auto-advance when the timer hits zero. Any browser can fire (admins first,
  // see autoAdvanceDelayMs); the route is idempotent. Keyed by (player,
  // version) so a browser fires once per state. A refused or failed attempt
  // clears the key and retries, so one bad answer cannot stall the auction.
  const runAdvanceRef = useRef<(opts?: { auto?: boolean }) => Promise<void>>(async () => {});

  useEffect(() => {
    if (effectivePhase !== "LIVE") return;
    if (!localAuctionState.currentPlayerId || !localAuctionState.expiresAt) return;
    if (remainingSeconds > 0) return;

    const key = `${localAuctionState.currentPlayerId}:${localAuctionState.version}`;
    if (autoAdvanceKey.current === key) return;

    const msUntilExpiry = new Date(localAuctionState.expiresAt).getTime() - getCorrectedNowMs();
    const timer = window.setTimeout(() => {
      if (autoAdvanceKey.current === key) return;
      autoAdvanceKey.current = key;
      void runAdvanceRef.current({ auto: true });
      // With the live socket open the server clock sells; this is the backup.
    }, autoAdvanceDelayMs(msUntilExpiry, isAdmin) + (liveOpen ? 3000 : 0));

    return () => window.clearTimeout(timer);
  }, [
    advanceRetry,
    effectivePhase,
    isAdmin,
    liveOpen,
    localAuctionState.currentPlayerId,
    localAuctionState.expiresAt,
    localAuctionState.version,
    remainingSeconds,
  ]);

  useEffect(() => {
    if (effectivePhase !== "ROUND_END" || !hasAssignedTeams) return;
    setSelectedPlayerIds(
      Array.from(
        new Set(
          localRoundInterests
            .filter(
              (entry) =>
                entry.round === localAuctionState.currentRound + 1 &&
                ballotTeamIds.has(entry.teamId),
            )
            .map((entry) => entry.playerId),
        ),
      ),
    );
  }, [ballotTeamIds, effectivePhase, hasAssignedTeams, localAuctionState.currentRound, localRoundInterests]);

  useEffect(() => {
    if (effectivePhase !== "ROUND_END" || hasAssignedTeams) return;
    setSelectedPlayerIds([]);
  }, [effectivePhase, hasAssignedTeams, localAuctionState.currentRound]);

  // When a member re-enters ROUND_END, pre-fill their draft from any existing ballot.
  // Depend on the CONTENT of the submitted ballot, never on array identity: every
  // background sync makes new arrays, which would wipe unsubmitted ticks.
  const myBallotKey = localRoundInterests
    .filter((entry) => entry.round === nextRound && entry.teamId === myOwnedTeam?.id)
    .map((entry) => entry.playerId)
    .sort()
    .join(",");
  const myTeamId = myOwnedTeam?.id;
  useEffect(() => {
    if (effectivePhase !== "ROUND_END" || !myTeamId) return;
    const existing = myBallotKey ? myBallotKey.split(",") : [];
    setInterestDraft(existing);
    setInterestSubmitted(existing.length > 0);
  }, [effectivePhase, localAuctionState.currentRound, myBallotKey, myTeamId]);

  async function runControlAction(
    command: "pause" | "resume",
    optimistic: string | null,
    setPending: (v: boolean) => void,
  ) {
    if (optimistic) setOptimisticPhase(optimistic);
    setPending(true);
    setActionError(null);

    const attempt = async () => {
      const result = await sendCommand(command);
      const payload = result.payload as {
        error?: string;
        code?: string;
        expiresAt?: string | null;
        lastEvent?: string | null;
        pausedRemainingMs?: number | null;
        phase?: string;
        version?: number;
      };
      return { response: result, payload };
    };

    try {
      let { response, payload } = await attempt();
      // Retry once on version conflict — realtime may not have delivered latest state yet
      if (response.status === 409) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        ({ response, payload } = await attempt());
      }
      if (!response.ok) {
        setOptimisticPhase(null);
        throw new Error(payload.error ?? "Auction action failed.");
      }
      if (payload.phase) {
        const patch = {
          phase: payload.phase as typeof localAuctionState.phase,
          expiresAt: payload.expiresAt ?? null,
          pausedRemainingMs: payload.pausedRemainingMs ?? null,
          version: payload.version,
          lastEvent: payload.lastEvent ?? localAuctionStateRef.current.lastEvent,
        };
        localAuctionStateRef.current = mergeAuctionState(localAuctionStateRef.current, patch);
        setLocalAuctionState((curr) => mergeAuctionState(curr, patch));
        setOptimisticPhase(null);
        try {
          if (typeof payload.version === "number") {
            channelRef.current?.send({
              type: "broadcast",
              event: "AUCTION_STATE_PATCH",
              payload: patch,
            });
          } else {
            channelRef.current?.send({ type: "broadcast", event: "REFRESH_ROOM" });
          }
        } catch {}
      } else {
        try {
          channelRef.current?.send({ type: "broadcast", event: "REFRESH_ROOM" });
        } catch {}
      }
    } catch (err) {
      setOptimisticPhase(null);
      setActionError(toErrorMessage(err));
    } finally {
      setPending(false);
    }
  }

  function retryAutoAdvance() {
    window.setTimeout(() => {
      autoAdvanceKey.current = null;
      setAdvanceRetry((count) => count + 1);
    }, 1500);
  }

  async function runAdvance({ auto = false }: { auto?: boolean } = {}) {
    setAdvancePending(true);
    setActionError(null);
    try {
      const currentTargetPlayerId = localAuctionStateRef.current.currentPlayerId;
      const requestBody: {
        expectedPlayerId: string | null;
        expectedVersion?: number;
        auto?: boolean;
      } = {
        expectedPlayerId: currentTargetPlayerId,
      };
      if (auto) {
        requestBody.expectedVersion = localAuctionStateRef.current.version;
        requestBody.auto = true;
      }

      const attempt = async () => {
        const res = await sendCommand("advance", requestBody);
        const body = res.payload as {
          error?: string;
          expiresAt?: string | null;
          phase?: string;
          previousPlayerId?: string | null;
          previousPlayerStatus?: "SOLD" | "UNSOLD" | null;
          round?: number;
          playerId?: string | null;
          noop?: boolean;
          version?: number;
          winningBid?: number | null;
          winningTeamId?: string | null;
        };
        return { response: res, payload: body };
      };

      let { response, payload } = await attempt();
      if (!auto && response.status === 409) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        ({ response, payload } = await attempt());
      }
      if (response.ok && payload.noop) {
        // Another tab resolved it first, or our state is stale. Fetch the
        // truth; no broadcast, the winning tab already sent one.
        requestFullSync();
        if (auto) retryAutoAdvance();
        return;
      }
      if (response.status === 409) {
        requestFullSync();
        if (auto) {
          retryAutoAdvance();
          return;
        }
      }
      if (!response.ok) throw new Error(payload.error ?? "Auction action failed.");
      const prevVersion = localAuctionStateRef.current.version;
      const isNews = (payload.version ?? 0) > prevVersion;
      if (isNews && payload.version !== undefined) {
        localAuctionStateRef.current = { ...localAuctionStateRef.current, version: payload.version };
      }
      const resolvedAt = new Date().toISOString();
      const optimisticExpiresAt = payload.expiresAt ?? null;
      const previousPlayerId = payload.previousPlayerId ?? currentPlayer?.id ?? null;
      const previousPlayer =
        localPlayersRef.current.find((player) => player.id === previousPlayerId) ??
        currentPlayer;
      const previousPlayerStatus =
        payload.previousPlayerStatus ??
        (currentBid !== null && currentTeam ? "SOLD" : "UNSOLD");
      const winningTeamId =
        payload.winningTeamId ?? (previousPlayerStatus === "SOLD" ? currentTeam?.id ?? null : null);
      const winningBid =
        payload.winningBid ?? (previousPlayerStatus === "SOLD" ? currentBid : null);
      const winningTeam = winningTeamId
        ? localTeamsRef.current.find((team) => team.id === winningTeamId) ?? currentTeam
        : null;

      if (isNews && previousPlayer) {
        if (previousPlayerStatus === "SOLD" && winningTeamId && winningBid !== null) {
          setLocalPlayers((curr) =>
            curr.map((player) =>
              player.id === previousPlayer.id
                ? {
                    ...player,
                    status: "SOLD",
                    currentTeamId: winningTeamId,
                    soldPrice: winningBid,
                    statusChangedAt: resolvedAt,
                  }
                : player,
            ),
          );
          setLocalTeams((curr) =>
            curr.map((team) =>
              team.id === winningTeamId
                ? { ...team, purseRemaining: team.purseRemaining - winningBid }
                : team,
            ),
          );
          setLocalSquads((curr) => [
            {
              id: `optimistic-${previousPlayer.id}-${Date.now()}`,
              roomId: snapshot.room.id,
              teamId: winningTeamId,
              playerId: previousPlayer.id,
              purchasePrice: winningBid,
              acquiredInRound: localAuctionState.currentRound,
              createdAt: resolvedAt,
            },
            ...curr,
          ]);
        } else {
          setLocalPlayers((curr) =>
            curr.map((player) =>
              player.id === previousPlayer.id
                ? { ...player, status: "UNSOLD", currentTeamId: null, soldPrice: null, statusChangedAt: resolvedAt }
                : player,
            ),
          );
        }
      }
      setLocalAuctionState((curr) => {
        const next = mergeAuctionState(curr, {
          phase: (payload.phase as typeof curr.phase | undefined) ?? curr.phase,
          currentRound: payload.round ?? curr.currentRound,
          currentPlayerId: payload.playerId ?? null,
          currentBid: null,
          currentTeamId: null,
          expiresAt: optimisticExpiresAt,
          pausedRemainingMs: null,
          skipVoteTeamIds: [],
          version: payload.version,
        });
        localAuctionStateRef.current = next;
        return next;
      });

      // Fire the overlay directly for the admin (other users get it from the AUCTION_ADVANCED broadcast handler)
      if (previousPlayer) {
        const isSold = previousPlayerStatus === "SOLD" && winningTeam && winningBid !== null;
        showResult({
          kind: isSold ? "SOLD" : "UNSOLD",
          playerName: previousPlayer.name,
          teamName: isSold ? winningTeam.name : undefined,
          price: isSold ? winningBid : undefined,
        });
      }
      channelRef.current?.send({
        type: "broadcast",
        event: "AUCTION_ADVANCED",
        payload: {
          phase: payload.phase ?? localAuctionState.phase,
          round: payload.round ?? localAuctionState.currentRound,
          playerId: payload.playerId ?? null,
          previousPlayerId,
          previousPlayerStatus,
          winningTeamId,
          winningBid,
          expiresAt: optimisticExpiresAt,
          version: payload.version ?? localAuctionState.version,
        } satisfies LiveSale,
      });
      const nextVersion = payload.version ?? localAuctionStateRef.current.version;
      const nextPhase = payload.phase ?? localAuctionStateRef.current.phase;
      if (!isNews || !liveOpenRef.current || nextPhase !== "LIVE" || nextVersion > prevVersion + 2) {
        requestFullSync();
      } else {
        syncedVersionRef.current = nextVersion;
      }
    } catch (err) {
      // Members should not see errors from a request they did not make.
      if (!auto || isAdmin) setActionError(toErrorMessage(err));
      if (auto) retryAutoAdvance();
      else autoAdvanceKey.current = null;
    } finally {
      setAdvancePending(false);
    }
  }
  runAdvanceRef.current = runAdvance;

  async function handleEndRound() {
    setEndRoundPending(true);
    setActionError(null);
    try {
      const res = await sendCommand("endRound");
      const payload = res.payload as { error?: string; phase?: string; version?: number };
      if (!res.ok) throw new Error(payload.error ?? "Failed to end round.");
      setEndRoundConfirmOpen(false);
      if (payload.phase === "COMPLETED") {
        router.push(`/room/${snapshot.room.code}`);
        router.refresh();
        return;
      }
      if (payload.phase) {
        setLocalAuctionState((curr) => {
          const next = mergeAuctionState(curr, {
            phase: payload.phase as typeof curr.phase,
            currentPlayerId: null,
            currentBid: null,
            currentTeamId: null,
            expiresAt: null,
            pausedRemainingMs: null,
            skipVoteTeamIds: [],
            lastEvent: "ROUND_END",
            version: typeof payload.version === "number" ? payload.version : curr.version,
          });
          localAuctionStateRef.current = next;
          return next;
        });
      }
      channelRef.current?.send({ type: "broadcast", event: "REFRESH_ROOM" });
      requestFullSync();
      router.refresh();
    } catch (err) {
      setActionError(toErrorMessage(err));
    } finally {
      setEndRoundPending(false);
    }
  }

  async function handleStartNextRound() {
    if (selectedPlayerIds.length === 0) {
      setActionError("Select at least one player for the next round.");
      return;
    }
    setNextRoundPending(true);
    setActionError(null);
    try {
      const res = await sendCommand("nextRound", { playerIds: selectedPlayerIds });
      const payload = res.payload as {
        error?: string;
        expiresAt?: string | null;
        playerId?: string | null;
        round?: number;
        selectedPlayerIds?: string[];
        version?: number;
      };
      if (!res.ok) throw new Error(payload.error ?? "Failed to start next round.");
      const nextPlayerIds = payload.selectedPlayerIds ?? selectedPlayerIds;
      setLocalPlayers((curr) =>
        curr.map((player) =>
          nextPlayerIds.includes(player.id) && player.status === "UNSOLD"
            ? { ...player, status: "AVAILABLE" }
            : player,
        ),
      );
      setLocalAuctionState((curr) =>
        mergeAuctionState(curr, {
          phase: "LIVE",
          currentRound: payload.round ?? curr.currentRound,
          currentPlayerId: payload.playerId ?? nextPlayerIds[0] ?? null,
          currentBid: null,
          currentTeamId: null,
          expiresAt: payload.expiresAt ?? null,
          pausedRemainingMs: null,
          skipVoteTeamIds: [],
          version: payload.version,
        }),
      );
      setSelectedPlayerIds([]);
      channelRef.current?.send({ type: "broadcast", event: "REFRESH_ROOM" });
      requestFullSync();
    } catch (err) {
      setActionError(toErrorMessage(err));
    } finally {
      setNextRoundPending(false);
    }
  }

  async function handleSubmitInterest() {
    if (!myOwnedTeam) return;
    setInterestPending(true);
    setActionError(null);
    try {
      const res = await fetch(
        `/api/rooms/${snapshot.room.code}/auction/round-interest`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ teamId: myOwnedTeam.id, playerIds: interestDraft }),
        },
      );
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(payload.error ?? "Failed to submit interest.");
      const nextRound = localAuctionState.currentRound + 1;
      setLocalRoundInterests((curr) => [
        ...curr.filter(
          (entry) => !(entry.round === nextRound && entry.teamId === myOwnedTeam.id),
        ),
        ...interestDraft.map((playerId) => ({
          round: nextRound,
          teamId: myOwnedTeam.id,
          playerId,
        })),
      ]);
      setInterestSubmitted(true);
      requestFullSync();
      channelRef.current?.send({ type: "broadcast", event: "REFRESH_ROOM" });
    } catch (err) {
      setActionError(toErrorMessage(err));
    } finally {
      setInterestPending(false);
    }
  }

  async function handleSkipVote() {
    if (!myOwnedTeam) return;
    if (!isLive || !currentPlayer) return;
    setSkipVotePending(true);
    setBidError(null);
    try {
      const res = await sendCommand("skip", { teamId: myOwnedTeam.id });
      const payload = res.payload as {
        allVoted?: boolean;
        error?: string;
        expiresAt?: string | null;
        version?: number;
      };
      if (!res.ok) {
        setBidError(payload.error ?? "Failed to vote.");
        return;
      }
      setLocalAuctionState((curr) =>
        mergeAuctionState(curr, {
          expiresAt: payload.expiresAt ?? curr.expiresAt,
          lastEvent: payload.allVoted ? "ALL_SKIPPED" : "SKIP_VOTED",
          skipVoteTeamIds: curr.skipVoteTeamIds.includes(myOwnedTeam.id)
            ? curr.skipVoteTeamIds
            : [...curr.skipVoteTeamIds, myOwnedTeam.id],
          version: payload.version,
        }),
      );
    } catch (err) {
      setBidError(toErrorMessage(err));
    } finally {
      setSkipVotePending(false);
    }
  }

  async function handleBid(increment?: number, teamIdOverride?: string): Promise<string | null> {
    const teamId = teamIdOverride ?? bidTeamId;
    if (!teamId) {
      const msg = "No team selected.";
      setBidError(msg);
      return msg;
    }
    if (!isBiddingOpen) {
      const msg = "Bidding time has ended for this player.";
      setBidError(msg);
      return msg;
    }
    setBidPending(true);
    setBidError(null);
    try {
      // What this screen shows right now, so the server never bids on another
      // player or at a higher price than the button said.
      const res = await sendCommand("bid", {
        teamId,
        increment,
        expectedPlayerId: currentPlayer?.id,
        expectedAmount: currentPlayer
          ? getNextBidAmount(currentPlayer, localAuctionState, increment)
          : undefined,
      });
      const payload = res.payload as {
        error?: string;
        amount?: number;
        expiresAt?: string | null;
        timerSeconds?: number;
        version?: number;
      };
      if (!res.ok) {
        const message = payload.error ?? "Bid failed.";
        setBidError(message);
        requestFullSync(); // a refused bid usually means our view is behind
        return message;
      } else {
        const nextAmount =
          typeof payload.amount === "number" &&
          Number.isFinite(payload.amount) &&
          payload.amount > 0
            ? payload.amount
            : currentPlayer
              ? getNextBidAmount(currentPlayer, localAuctionState, increment)
              : (currentBid ?? 0);
        const nextTimerSeconds = payload.timerSeconds ?? localTimerSeconds;
        const nextExpiresAt =
          payload.expiresAt ??
          new Date(getCorrectedNowMs() + nextTimerSeconds * 1000).toISOString();
        const nextVersion =
          typeof payload.version === "number" && Number.isFinite(payload.version)
            ? payload.version
            : localAuctionStateRef.current.version + 1;
        setLocalTimerSeconds(nextTimerSeconds);
        const patch = {
          currentBid: nextAmount,
          currentTeamId: teamId,
          expiresAt: nextExpiresAt,
          version: nextVersion,
          lastEvent: "NEW_BID",
        };
        localAuctionStateRef.current = mergeAuctionState(localAuctionStateRef.current, patch);
        setLocalAuctionState((curr) => mergeAuctionState(curr, patch));
        if (
          typeof payload.amount !== "number" ||
          !Number.isFinite(payload.amount) ||
          typeof payload.version !== "number" ||
          !Number.isFinite(payload.version)
        ) {
          requestFullSync();
        }
        setLocalBids((curr) => [
          {
            id: `optimistic-bid-${Date.now()}`,
            roomId: snapshot.room.id,
            playerId: currentPlayer?.id ?? curr[0]?.playerId ?? "",
            teamId,
            amount: nextAmount,
            createdAt: new Date().toISOString(),
            createdBy: snapshot.user?.id ?? "unknown",
          },
          ...curr.filter(
            (item) =>
              !(item.playerId === currentPlayer?.id && item.teamId === teamId && item.amount === nextAmount),
          ),
        ]);
        channelRef.current?.send({
          type: "broadcast",
          event: ROOM_EVENTS.newBid,
          payload: {
            playerId: currentPlayer?.id ?? "",
            teamId,
            amount: nextAmount,
            expiresAt: nextExpiresAt,
            timerSeconds: nextTimerSeconds,
            version: nextVersion,
          } satisfies LiveBid,
        });
        return null;
      }
    } catch (err) {
      const message = toErrorMessage(err);
      setBidError(message);
      return message;
    } finally {
      setBidPending(false);
    }
  }

  const handleBidRef = useRef(handleBid);
  handleBidRef.current = handleBid;

  useEffect(() => {
    const context: AuctionAssistantContext = {
      roomCode: snapshot.room.code,
      phase: effectivePhase,
      currentPlayerName: currentPlayer?.name ?? null,
      currentBid,
      basePrice: currentPlayer?.basePrice ?? null,
      currentLeadingTeamName: currentTeam?.name ?? null,
      allowedIncrements,
      recommendedIncrement,
      canOpenBid: Boolean(
        currentBid === null &&
          currentPlayer &&
          selectedTeam &&
          selectedTeam.purseRemaining >= currentPlayer.basePrice,
      ),
      isBiddingOpen,
    };

    window.__SFL_AUCTION_CONTEXT__ = context;

    const handleAiCommand = async (event: Event) => {
      const detail = (event as CustomEvent<AiAuctionCommand>).detail;
      if (!detail) return;

      const respond = (payload: AiAuctionResponse) => {
        window.dispatchEvent(
          new CustomEvent<AiAuctionResponse>("sfl-ai-auction-response", {
            detail: payload,
          }),
        );
      };

      if (detail.type === "highlight-best-bid") {
        if (currentBid === null) {
          setAiHighlightOpenBid(true);
          setAiHighlightedIncrement(null);
          respond({
            ok: true,
            message:
              currentPlayer && selectedTeam && selectedTeam.purseRemaining >= currentPlayer.basePrice
                ? `Highlighted the open bid for ${currentPlayer.name}.`
                : "Open bid is not available right now.",
            highlightedIncrement: null,
          });
          return;
        }

        if (recommendedIncrement !== null) {
          setAiHighlightedIncrement(recommendedIncrement);
          setAiHighlightOpenBid(false);
          respond({
            ok: true,
            message: `Highlighted +${formatIncrement(recommendedIncrement)}.`,
            highlightedIncrement: recommendedIncrement,
          });
          return;
        }

        respond({ ok: false, message: "No valid next bid option is available right now." });
        return;
      }

      if (detail.type !== "place-bid") {
        return;
      }

      if (!isBiddingOpen && currentBid !== null) {
        respond({ ok: false, message: "Bidding is closed for the current player." });
        return;
      }

      let resolvedIncrement: number | undefined;
      if (currentBid === null) {
        if (currentPlayer && detail.amount === currentPlayer.basePrice) {
          resolvedIncrement = undefined;
        } else {
          respond({
            ok: false,
            message: currentPlayer
              ? `Use ${formatCurrencyShort(currentPlayer.basePrice)} to open the bidding for ${currentPlayer.name}.`
              : "There is no active player to bid on.",
          });
          return;
        }
      } else {
        resolvedIncrement =
          allowedIncrements.find((increment) => increment === detail.amount) ??
          allowedIncrements.find((increment) => currentBid + increment === detail.amount);

        if (!resolvedIncrement) {
          respond({
            ok: false,
            message: `That amount is not a valid next bid. Try ${allowedIncrements
              .map((increment) => `+${formatIncrement(increment)}`)
              .join(", ")}.`,
          });
          return;
        }
      }

      setAiHighlightOpenBid(currentBid === null);
      setAiHighlightedIncrement(resolvedIncrement ?? null);
      const error = await handleBidRef.current(resolvedIncrement);
      respond({
        ok: !error,
        message:
          error ??
          (currentBid === null
            ? `Opened the bidding for ${currentPlayer?.name ?? "the player"}.`
            : `Placed +${formatIncrement(resolvedIncrement ?? 0)} on ${currentPlayer?.name ?? "the player"}.`),
        highlightedIncrement: resolvedIncrement ?? null,
      });
    };

    window.addEventListener("sfl-ai-auction-command", handleAiCommand as EventListener);
    return () => {
      window.removeEventListener("sfl-ai-auction-command", handleAiCommand as EventListener);
    };
  }, [
    allowedIncrements,
    currentBid,
    currentPlayer,
    currentTeam,
    effectivePhase,
    isBiddingOpen,
    recommendedIncrement,
    selectedTeam,
    snapshot.room.code,
  ]);

  async function sendChatEntry(kind: "text" | "emoji", text: string) {
    const payload: ChatMessagePayload = {
      id: `${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      kind,
      userId: snapshot.user?.id ?? null,
      userName: snapshot.user?.displayName ?? snapshot.user?.email ?? "Member",
      userAvatarUrl: snapshot.user?.avatarUrl ?? null,
      userTag: myOwnedTeam?.shortCode ?? (isAdmin ? "ADMIN" : null),
      teamName: myOwnedTeam?.name ?? null,
      teamShortCode: myOwnedTeam?.shortCode ?? null,
      text,
      sentAt: new Date().toISOString(),
    };

    setChatMessages((curr) =>
      [
        ...curr,
        {
          id: payload.id,
          kind: payload.kind,
          userId: payload.userId,
          userName: payload.userName,
          userAvatarUrl: payload.userAvatarUrl,
          userTag: payload.userTag,
          teamName: payload.teamName,
          teamShortCode: payload.teamShortCode,
          text: payload.text,
          sentAt: payload.sentAt,
          isOwn: true,
        },
      ].slice(-50),
    );

    if (!channelRef.current) return;
    await channelRef.current.send({
      type: "broadcast",
      event: ROOM_EVENTS.chatMessage,
      payload,
    });
  }

  const feedItems = useMemo(
    () =>
      [
        ...localBids.map((b) => ({
          type: "BID" as const, id: b.id, createdAt: b.createdAt, teamId: b.teamId, playerId: b.playerId, amount: b.amount,
        })),
        // A retained player was kept before the auction, so he is not a sale in the feed.
        ...localSquads.filter((sq) => !sq.isRetained).map((sq) => ({
          type: "SOLD" as const, id: `sq-${sq.id}`, createdAt: sq.createdAt, teamId: sq.teamId, playerId: sq.playerId, amount: sq.purchasePrice,
        })),
        // An unsold lot has no bid or squad row; its status time places it in the feed.
        ...localPlayers.flatMap((p) =>
          p.status === "UNSOLD" && p.statusChangedAt
            ? [{ type: "UNSOLD" as const, id: `un-${p.id}`, createdAt: p.statusChangedAt, teamId: null, playerId: p.id, amount: null }]
            : [],
        ),
      ]
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 12),
    [localBids, localPlayers, localSquads],
  );
  // Must stay stable between timer ticks so the memoized ticker does not re-render.
  const soldTickerItems = useMemo(() => {
    const playerById = new Map(localPlayers.map((item) => [item.id, item]));
    const teamById = new Map(localTeams.map((item) => [item.id, item]));
    return localSquads.map((entry) => {
      const player = playerById.get(entry.playerId);
      const team = teamById.get(entry.teamId);
      return {
        id: entry.id,
        playerName: player?.name ?? "Unknown player",
        teamCode: team?.shortCode ?? "?",
        teamName: team?.name ?? null,
        amount: entry.purchasePrice,
        role: player?.role ?? "",
        card: snapshot.playerCards[entry.playerId],
      };
    });
  }, [localPlayers, localSquads, localTeams, snapshot.playerCards]);

  return (
    <>
      {/* SOLD / UNSOLD overlay */}
      {resultOverlay && (() => {
        const isSold = resultOverlay.kind === "SOLD";
        return (
          <div
            className={`result-overlay ${isSold ? "sold" : "unsold"}`}
            onClick={() => {
              if (overlayTimeoutRef.current !== null) {
                window.clearTimeout(overlayTimeoutRef.current);
                overlayTimeoutRef.current = null;
              }
              setResultOverlay(null);
            }}
            role="status"
            title="Tap to dismiss"
          >
            <ElectricBorder
              active
              borderRadius={20}
              chaos={0.85}
              color={isSold ? "#34d399" : "#fb7185"}
              glowColor={isSold ? "#fde68a" : "#f59e0b"}
              intro
              speed={1.2}
            >
              <div className="result-overlay-card">
                <BlurText
                  animateBy="letters"
                  className="result-overlay-label"
                  color={isSold ? "#a7f3d0" : "#fecdd3"}
                  delay={45}
                  effect="zoom"
                  fromColor="#ffffff"
                  stepDuration={0.3}
                  text={resultOverlay.kind}
                  trigger="load"
                />
                <div className="result-overlay-sub">
                  <ShinyText
                    color="#ffffff"
                    shineColor={isSold ? "#34d399" : "#fde68a"}
                    speed={2.4}
                    text={resultOverlay.playerName}
                  />
                  {isSold && resultOverlay.teamName && resultOverlay.price && (
                    <span style={{ display: "block", marginTop: "0.35rem", fontSize: "0.82em", opacity: 0.92 }}>
                      to <strong>{resultOverlay.teamName}</strong> for <strong>{formatCurrencyShort(resultOverlay.price)}</strong>
                    </span>
                  )}
                </div>
                <span className="result-overlay-hint">Tap to dismiss</span>
              </div>
            </ElectricBorder>
          </div>
        );
      })()}

      {endRoundConfirmOpen && (
        <div className="app-modal-backdrop" onClick={() => setEndRoundConfirmOpen(false)}>
          <div
            className="app-modal"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
            aria-modal="true"
          >
            <div className="app-modal-head">
              <h3 style={{ margin: 0 }}>
                {hasAvailablePlayers ? "End round" : "Complete auction"}
              </h3>
            </div>
            <p className="subtle" style={{ margin: 0, lineHeight: 1.6 }}>
              {hasAvailablePlayers
                ? "All remaining available players will be marked unsold and the round will end. You can start another round later."
                : "This will complete the auction now. You can still start the auction again later if you want another round."}
            </p>
            {actionError && (
              <div className="notice warning" style={{ margin: 0 }}>
                {actionError}
              </div>
            )}
            <div className="app-modal-actions">
              <button
                className="button ghost"
                disabled={endRoundPending}
                onClick={() => setEndRoundConfirmOpen(false)}
                type="button"
              >
                Cancel
              </button>
              <button
                className="button danger"
                disabled={endRoundPending}
                onClick={() => void handleEndRound()}
                type="button"
              >
                {endRoundPending
                  ? hasAvailablePlayers
                    ? "Ending..."
                    : "Completing..."
                  : hasAvailablePlayers
                  ? "End round"
                  : "Complete auction"}
              </button>
            </div>
          </div>
        </div>
      )}

      <div
        className={`drawer-backdrop${chatOpen ? " open" : ""}`}
        onClick={() => setChatOpen(false)}
      />
      <div
        className={`drawer-backdrop${squadOpen ? " open" : ""}`}
        onClick={() => setSquadOpen(false)}
      />

      {/* inert: a closed drawer is off screen, so the Tab key and screen readers must skip it. */}
      <div aria-label="Chat" className={`drawer-panel drawer-panel-left drawer-panel-chat${chatOpen ? " open" : ""}`} inert={!chatOpen} role="region">
        <div className="drawer-header-row">
          <h2
            style={{
              margin: 0,
              fontFamily: "var(--font-display)",
              letterSpacing: "-0.04em",
            }}
          >
            Chat
          </h2>
          <button
            className="button ghost"
            style={{ minHeight: "32px", padding: "0.3rem 0.75rem", fontSize: "0.85rem" }}
            onClick={() => setChatOpen(false)}
            type="button"
          >
            Close
          </button>
        </div>
        <AuctionChatPanel
          messages={chatMessages}
          onSendEmoji={(emoji) => sendChatEntry("emoji", emoji)}
          onSendMessage={(message) => sendChatEntry("text", message)}
        />
      </div>

      <div aria-label="Squads" className={`drawer-panel drawer-panel-right${squadOpen ? " open" : ""}`} inert={!squadOpen} role="region">
        <div className="drawer-header-row">
          <h2
            style={{
              margin: 0,
              fontFamily: "var(--font-display)",
              letterSpacing: "-0.04em",
            }}
          >
            Squads
          </h2>
          <button
            className="button ghost"
            style={{ minHeight: "32px", padding: "0.3rem 0.75rem", fontSize: "0.85rem" }}
            onClick={() => setSquadOpen(false)}
            type="button"
          >
            Close
          </button>
        </div>
        <SquadBoard
          currentUserId={snapshot.user?.id ?? null}
          embedded
          isAdmin={isAdmin}
          members={snapshot.members}
          phase={localAuctionState.phase}
          playerCards={snapshot.playerCards}
          players={localPlayers}
          roomCode={snapshot.room.code}
          squads={localSquads}
          teams={localTeams}
          onPlayerDropped={(info) => {
            setLocalSquads((curr) => curr.filter((entry) => entry.id !== info.entryId));
            setLocalTeams((curr) =>
              curr.map((team) =>
                team.id === info.teamId
                  ? { ...team, purseRemaining: team.purseRemaining + info.refund }
                  : team,
              ),
            );
            setLocalPlayers((curr) =>
              curr.map((player) =>
                player.id === info.playerId
                  ? { ...player, status: "AVAILABLE", currentTeamId: null, soldPrice: null, statusChangedAt: new Date().toISOString() }
                  : player,
              ),
            );
            channelRef.current?.send({ type: "broadcast", event: "REFRESH_ROOM" });
            requestFullSync();
          }}
        />
      </div>

      {!chatOpen && (
        <div className="drawer-tab-stack drawer-tab-stack-left">
          <button
            className="drawer-tab secondary"
            onClick={() => setChatOpen(true)}
            type="button"
          >
            CHAT
          </button>
        </div>
      )}

      {!squadOpen && (
        <div className="drawer-tab-stack drawer-tab-stack-right">
          <button
            className="drawer-tab"
            onClick={() => setSquadOpen(true)}
            type="button"
          >
            SQUADS
          </button>
        </div>
      )}

      <div className="auction-full">
        <h1 className="sr-only">Auction: {snapshot.room.name}</h1>
        {/* TOP NAV BAR */}
        <header className="auction-topbar">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.65rem",
              flexWrap: "wrap",
              minWidth: 0,
            }}
          >
            <span
              style={{ display: "flex", alignItems: "center", gap: "0.55rem", flexShrink: 0 }}
            >
              <span className="brand" style={{ fontSize: "1rem", display: "inline-flex" }}>
                <SiteLogo size={20} />
              </span>
              <span style={{ opacity: 0.35, fontSize: "0.85rem" }}>•</span>
              <span style={{ fontFamily: "var(--font-display)", fontWeight: 600, fontSize: "0.9rem" }}>
                {snapshot.room.name}
              </span>
            </span>
            <span className="pill">Round {localAuctionState.currentRound}</span>
            <span className="pill">
              {soldCount}/{localPlayers.length} sold
            </span>
            <span className="pill highlight">{isReady ? "Ready" : auctionPhaseLabel(effectivePhase)}</span>
            {myOwnedTeam && (
              <span className="my-team-chip">
                <UserAvatar
                  avatarUrl={snapshot.user?.avatarUrl}
                  name={snapshot.user?.displayName ?? snapshot.user?.email ?? myOwnedTeam.name}
                  roleLabel={isAdmin ? "Admin + Owner" : "Owner"}
                  size={24}
                  teamName={myOwnedTeam.name}
                  teamShortCode={myOwnedTeam.shortCode}
                  userId={snapshot.user?.id}
                />
                <span className="user-profile-acronym" style={{ fontSize: "0.66rem", padding: "0.1rem 0.36rem" }}>
                  {myOwnedTeam.shortCode}
                </span>
                <span className="my-team-chip-name">{myOwnedTeam.name}</span>
                <span className="my-team-chip-count">
                  {myOwnedTeamCount}/{myOwnedTeam.squadLimit}
                </span>
                <span className="my-team-chip-purse">
                  {formatCurrencyShort(myOwnedTeam.purseRemaining)}
                </span>
              </span>
            )}
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.45rem",
              flexShrink: 0,
            }}
          >
            <ActionLink
              className="button ghost auction-room-btn"
              href={`/room/${snapshot.room.code}`}
              pendingLabel="Room…"
            >
              ← Room
            </ActionLink>
            {actionError && (
              <span
                style={{
                  fontSize: "0.75rem",
                  color: "var(--danger)",
                  maxWidth: "180px",
                  lineHeight: 1.3,
                }}
              >
                {actionError}
              </span>
            )}

            {isAdmin && (
              <div className="auction-admin-controls">
                <button
                  className="button ghost"
                  style={{ minHeight: "34px", padding: "0.35rem 0.8rem", fontSize: "0.82rem" }}
                  disabled={pausePending || effectivePhase !== "LIVE"}
                  onClick={() =>
                    void runControlAction(
                      "pause",
                      null,
                      setPausePending,
                    )
                  }
                  type="button"
                >
                  {pausePending ? "Pausing..." : "Pause"}
                </button>
                <button
                  className="button secondary"
                  style={{ minHeight: "34px", padding: "0.35rem 0.8rem", fontSize: "0.82rem" }}
                  disabled={resumePending || effectivePhase !== "PAUSED"}
                  onClick={() =>
                    void runControlAction(
                      "resume",
                      null,
                      setResumePending,
                    )
                  }
                  type="button"
                >
                  {resumePending ? (isReady ? "Starting..." : "Resuming...") : isReady ? "Start timer" : "Resume"}
                </button>
                <button
                  className="button"
                  style={{ minHeight: "34px", padding: "0.35rem 0.8rem", fontSize: "0.82rem" }}
                  disabled={advancePending || effectivePhase !== "LIVE"}
                  onClick={() => void runAdvance()}
                  type="button"
                >
                  {advancePending ? "Selling..." : "Sell / next"}
                </button>
                {effectivePhase !== "ROUND_END" && (
                  <button
                    className="button danger"
                    style={{ minHeight: "34px", padding: "0.35rem 0.8rem", fontSize: "0.82rem" }}
                    disabled={endRoundPending}
                    onClick={() => {
                      setActionError(null);
                      setEndRoundConfirmOpen(true);
                    }}
                    type="button"
                  >
                    {hasAvailablePlayers ? "End round" : "Complete auction"}
                  </button>
                )}
              </div>
            )}

            <span className="pill auction-user-pill" style={{ fontSize: "0.78rem", gap: "0.4rem" }}>
              <UserAvatar
                avatarUrl={snapshot.user?.avatarUrl}
                name={snapshot.user?.displayName ?? snapshot.user?.email ?? "Guest"}
                roleLabel={isAdmin ? "Admin" : "Member"}
                size={20}
                teamName={myOwnedTeam?.name}
                teamShortCode={myOwnedTeam?.shortCode}
                userId={snapshot.user?.id}
              />
              <span>{snapshot.user?.displayName ?? snapshot.user?.email ?? "Guest"}</span>
              {myOwnedTeam ? (
                <span className="user-profile-acronym" style={{ fontSize: "0.64rem", padding: "0.08rem 0.34rem" }}>
                  {myOwnedTeam.shortCode}
                </span>
              ) : null}
            </span>
          </div>
        </header>

        {soldTickerItems.length > 0 && (
          <SoldPlayerShowcase items={soldTickerItems} showDetail={false} variant="ticker" />
        )}

        {/* MAIN BODY */}
        <div className={`auction-body${showPlayerBidBar ? " has-bottom-bar" : ""}`}>
          <div className="auction-content">
            {/* Player spotlight */}
            <SpotlightCard
              className="panel liquid-glass"
              spotlightColor="rgba(56, 189, 248, 0.22)"
              style={
                {
                  padding: "var(--sp-5)",
                  borderRadius: "22px",
                  "--spotlight-card-surface": "transparent",
                  "--spotlight-card-border": "rgba(255, 255, 255, 0.14)",
                  "--spotlight-card-shadow": "var(--sh-md), var(--sh-inset)",
                } as React.CSSProperties
              }
            >
              <div
                className="player-spotlight-row"
                style={{
                  display: "flex",
                  gap: "1rem",
                  alignItems: "flex-start",
                  flexWrap: "wrap",
                  position: "relative",
                  zIndex: 1,
                  minWidth: 0,
                }}
              >
                <div className={`player-avatar${currentPlayer ? " player-avatar--photo" : ""}`}>
                  {currentPlayer ? (
                    <PlayerPhoto card={currentCard} eager key={currentPlayer.id} name={currentPlayer.name} size="100%" />
                  ) : (
                    "?"
                  )}
                </div>

                <div style={{ flex: "1 1 180px", minWidth: 0, maxWidth: "100%" }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "0.5rem",
                      marginBottom: "0.4rem",
                      flexWrap: "wrap",
                    }}
                  >
                    <span className="eyebrow">On the block</span>
                    {currentPlayer ? (
                      <span className={`role-badge role-${currentPlayer.role.toUpperCase().replace(/[\s/]+/g, "-")}`}>{currentPlayer.role}</span>
                    ) : null}
                  </div>
                  <h2
                    style={{
                      margin: "0 0 0.2rem",
                      fontFamily: "var(--font-display)",
                      letterSpacing: "-0.04em",
                      fontSize: "clamp(1.4rem, 3.5vw, 2.2rem)",
                    }}
                  >
                    {currentPlayer?.name ?? "No active player"}
                  </h2>
                  {currentPlayer ? (
                    <div className="subtle" style={{ fontSize: "0.9rem" }}>
                      IPL team: {currentCard?.team ?? "-"} · ID: <span className="mono player-id">{currentCard?.uid ?? "-"}</span>
                    </div>
                  ) : null}
                  {currentCareerChips.length > 0 ? (
                    <div className="player-career-stats" aria-label="Career stats">
                      <span className="player-stat-scope">
                        {currentCard?.career?.statScope ?? "IPL"}
                      </span>
                      {currentCareerChips.map((chip) => (
                        <span className="player-stat-chip" key={chip.label}>
                          <span className="player-stat-chip-label">{chip.label}</span>
                          <span className="player-stat-chip-val">{chip.value}</span>
                        </span>
                      ))}
                    </div>
                  ) : currentPlayer ? (
                    <div className="subtle" style={{ fontSize: "0.82rem", marginTop: "0.45rem" }}>No career stats</div>
                  ) : null}
                </div>

                {/* Bid status */}
                <div className="bid-display">
                  <div className="bid-display-label">
                    {currentBid !== null ? "Current bid" : "Base price"}
                  </div>
                  <div className="bid-display-amount">
                    {currentBid !== null
                      ? formatCurrencyShort(currentBid)
                      : currentPlayer
                      ? formatCurrencyShort(currentPlayer.basePrice)
                      : "-"}
                  </div>
                      {currentTeam ? (() => {
                    const leadingOwner = currentTeam.ownerUserId
                      ? memberByUserId.get(currentTeam.ownerUserId) ?? null
                      : null;
                    return (
                      <div style={{ marginTop: "0.45rem", display: "flex", justifyContent: "center" }}>
                        <span className="pill highlight" style={{ fontSize: "0.73rem", gap: "0.4rem" }}>
                          <UserAvatar
                            avatarUrl={leadingOwner?.avatarUrl}
                            name={leadingOwner?.displayName ?? leadingOwner?.email ?? currentTeam.name}
                            size={18}
                            teamName={currentTeam.name}
                            teamShortCode={currentTeam.shortCode}
                            userId={leadingOwner?.userId ?? currentTeam.id}
                          />
                          <span>
                            {isLeading
                              ? `You're leading! (${currentTeam.shortCode})`
                              : `${currentTeam.shortCode} · ${currentTeam.name} leading`}
                          </span>
                        </span>
                      </div>
                    );
                  })() : currentPlayer ? (
                    <div
                      className="subtle"
                      style={{ marginTop: "0.4rem", fontSize: "0.78rem" }}
                    >
                      No bids yet
                    </div>
                  ) : null}
                </div>
              </div>
            </SpotlightCard>

            {/* Timer */}
            <div className="panel">
              <TimerBar
                isPaused={isPaused}
                pausedLabel={isReady ? "Waiting for the admin to start the timer" : undefined}
                remainingSeconds={remainingSeconds}
                totalSeconds={localTimerSeconds}
              />
            </div>

            {/* Stats strip */}
            <div className="stats-strip">
              <div className="stat-tile">
                <strong>{soldCount}</strong>Sold
              </div>
              <div className="stat-tile">
                <strong>{unsoldCount}</strong>Unsold
              </div>
              <div className="stat-tile">
                <strong>{localTeams.length}</strong>Teams
              </div>
              <div className="stat-tile">
                <strong>
                  {localAuctionState.currentBid !== null
                    ? formatCurrencyShort(localAuctionState.currentBid)
                    : "-"}
                </strong>
                Current bid
              </div>
            </div>

            <div className="panel">
              <details>
                <summary
                  style={{
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "1rem",
                    listStyle: "none",
                  }}
                >
                  <div>
                    <h3 style={{ margin: 0 }}>Auction pool</h3>
                    <div className="subtle" style={{ fontSize: "0.82rem", marginTop: "0.2rem" }}>
                      See everyone still in the auction without revealing the live order.
                    </div>
                  </div>
                  <span className="pill">{auctionPoolPlayers.length} players</span>
                </summary>
                <div className="player-line-grid" style={{ marginTop: "1rem" }}>
                  {auctionPoolPlayers.length === 0 ? (
                    <div className="empty-state" style={{ gridColumn: "1 / -1" }}>
                      No players left in the auction pool.
                    </div>
                  ) : (
                    auctionPoolPlayers.map((player) => (
                      <div
                        className={`player-line-card${player.id === localAuctionState.currentPlayerId ? " is-current" : ""}`}
                        key={player.id}
                      >
                        <PlayerLine card={snapshot.playerCards[player.id]} name={player.name} role={player.role} />
                      </div>
                    ))
                  )}
                </div>
              </details>
            </div>

            {/* ROUND_END — member interest ballot */}
            {effectivePhase === "ROUND_END" && myOwnedTeam && hasAssignedTeams && (() => {
              const atCap = localAuctionState.currentRound >= MAX_AUCTION_ROUNDS;
              if (atCap) {
                return (
                  <div className="notice warning">
                    Final round reached (max {MAX_AUCTION_ROUNDS}). Any remaining moves must happen via trades.
                  </div>
                );
              }
              return (
                <div className="panel" style={{ borderColor: "rgba(56, 189, 248, 0.34)", background: "rgba(56, 189, 248, 0.08)" }}>
                  <h3 style={{ margin: "0 0 0.25rem" }}>Round {localAuctionState.currentRound} complete</h3>
                  <p className="subtle" style={{ margin: "0 0 0.75rem", fontSize: "0.875rem" }}>
                    Pick the unsold players you want in Round {localAuctionState.currentRound + 1}.
                    Only the players selected by team owners will go into the next round.
                    {interestSubmitted ? " You can revise and resubmit until the next round starts." : ""}
                  </p>
                  <div className="checkbox-grid" style={{ marginBottom: "0.75rem" }}>
                    {unsoldPlayers.length === 0 ? (
                      <div className="subtle">No unsold players to carry forward.</div>
                    ) : (
                      unsoldPlayers.map((player) => (
                        <label className="checkbox-row" key={player.id} style={{ fontSize: "0.9rem" }}>
                          <input
                            checked={interestDraft.includes(player.id)}
                            disabled={interestPending}
                            onChange={() =>
                              setInterestDraft((ids) =>
                                ids.includes(player.id)
                                  ? ids.filter((x) => x !== player.id)
                                  : [...ids, player.id],
                              )
                            }
                            type="checkbox"
                          />
                          <PlayerLine card={snapshot.playerCards[player.id]} name={player.name} role={player.role} />
                          <span className="pill" style={{ marginLeft: "auto", fontSize: "0.75rem" }}>
                            {formatCurrencyShort(player.basePrice)}
                          </span>
                        </label>
                      ))
                    )}
                  </div>
                  <div className="button-row">
                    <button
                      className="button"
                      disabled={interestPending || unsoldPlayers.length === 0}
                      onClick={() => void handleSubmitInterest()}
                      type="button"
                    >
                      {interestPending
                        ? "Submitting..."
                        : interestSubmitted
                          ? `Update interest (${interestDraft.length})`
                          : `Submit interest (${interestDraft.length})`}
                    </button>
                    <button
                      className="button ghost"
                      disabled={interestPending}
                      onClick={() => setInterestDraft(unsoldPlayers.map((p) => p.id))}
                      type="button"
                    >
                      Select all
                    </button>
                    <button
                      className="button ghost"
                      disabled={interestPending}
                      onClick={() => setInterestDraft([])}
                      type="button"
                    >
                      Clear
                    </button>
                    {interestSubmitted && (
                      <span className="pill highlight" style={{ alignSelf: "center" }}>
                        Submitted
                      </span>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* ROUND_END — admin reviews interest and starts next round */}
            {effectivePhase === "ROUND_END" && isAdmin && (() => {
              const atCap = localAuctionState.currentRound >= MAX_AUCTION_ROUNDS;

              return (
                <div className="panel" style={{ borderColor: "rgba(56, 189, 248, 0.34)", background: "rgba(56, 189, 248, 0.08)" }}>
                  <h3 style={{ margin: "0 0 0.25rem" }}>Round {localAuctionState.currentRound} complete</h3>
                  {atCap ? (
                    <p className="subtle" style={{ margin: "0 0 0.75rem", fontSize: "0.875rem" }}>
                      Maximum of {MAX_AUCTION_ROUNDS} rounds reached. Complete the auction — any further moves must go through trades.
                    </p>
                  ) : shouldAdminManuallySelectNextRound ? (
                    <p className="subtle" style={{ margin: "0 0 0.75rem", fontSize: "0.875rem" }}>
                      No teams are assigned to users, so choose exactly which unsold players should go into Round {nextRound}.
                    </p>
                  ) : (
                    <p className="subtle" style={{ margin: "0 0 0.75rem", fontSize: "0.875rem" }}>
                      Team owner ballots received: <strong>{submittedBallotCount}/{totalBallotTeams}</strong>.
                      Only the players selected by owners will go into Round {nextRound}.
                    </p>
                  )}
                  <div className="checkbox-grid" style={{ marginBottom: "0.75rem" }}>
                    {unsoldPlayers.length === 0 ? (
                      <div className="subtle">No unsold players available.</div>
                    ) : (
                      unsoldPlayers.map((player) => {
                        const count = interestCountByPlayer.get(player.id) ?? 0;
                        return (
                          <label className="checkbox-row" key={player.id} style={{ fontSize: "0.9rem" }}>
                            <input
                              checked={selectedPlayerIds.includes(player.id)}
                              disabled={atCap || !shouldAdminManuallySelectNextRound}
                              onChange={() =>
                                setSelectedPlayerIds((ids) =>
                                  ids.includes(player.id)
                                    ? ids.filter((x) => x !== player.id)
                                    : [...ids, player.id],
                                )
                              }
                              type="checkbox"
                            />
                            <PlayerLine card={snapshot.playerCards[player.id]} name={player.name} role={player.role} />
                            <span style={{ marginLeft: "auto", display: "grid", gap: "0.25rem", justifyItems: "end" }}>
                              <span className="pill" style={{ fontSize: "0.75rem" }}>{formatCurrencyShort(player.basePrice)}</span>
                              {hasAssignedTeams && (
                                <span className={`pill${count > 0 ? " highlight" : ""}`} style={{ fontSize: "0.7rem" }}>
                                  {count} interested
                                </span>
                              )}
                            </span>
                          </label>
                        );
                      })
                    )}
                  </div>
                  {!atCap && hasAssignedTeams && selectedPlayerIds.length === 0 && (
                    <div className="notice warning" style={{ marginBottom: "0.75rem" }}>
                      No team owner has selected a player for Round {nextRound} yet.
                    </div>
                  )}
                  <div className="button-row">
                    {!atCap && (
                      <button
                        className="button secondary"
                        disabled={nextRoundPending || selectedPlayerIds.length === 0}
                        onClick={() => void handleStartNextRound()}
                        type="button"
                      >
                        {nextRoundPending
                          ? "Starting..."
                          : `Start Round ${nextRound} (${selectedPlayerIds.length} players)`}
                      </button>
                    )}
                    {!atCap && shouldAdminManuallySelectNextRound && (
                      <button
                        className="button ghost"
                        disabled={nextRoundPending}
                        onClick={() => setSelectedPlayerIds(unsoldPlayers.map((p) => p.id))}
                        type="button"
                      >
                        Select all
                      </button>
                    )}
                    {!atCap && shouldAdminManuallySelectNextRound && (
                      <button
                        className="button ghost"
                        disabled={nextRoundPending}
                        onClick={() => setSelectedPlayerIds([])}
                        type="button"
                      >
                        Clear
                      </button>
                    )}
                    <button
                      className="button danger"
                      disabled={nextRoundPending || endRoundPending}
                      onClick={() => {
                        setActionError(null);
                        setEndRoundConfirmOpen(true);
                      }}
                      type="button"
                    >
                      Complete auction
                    </button>
                  </div>
                </div>
              );
            })()}

            {effectivePhase === "ROUND_END" && !isAdmin && !myOwnedTeam && (
              <div className="notice warning">
                Round {localAuctionState.currentRound} ended —{" "}
                {hasAssignedTeams
                  ? "waiting for team owners to submit selections and for the admin to start the next round."
                  : "waiting for the admin to choose players for the next round."}
              </div>
            )}

            {/* Admin: full multi-team bid panel */}
            {isAdmin && effectivePhase !== "ROUND_END" && (
              <BidPanel
                auctionState={localAuctionState}
                currentMember={snapshot.currentMember}
                currentPlayer={currentPlayer}
                highlightIncrement={aiHighlightedIncrement}
                highlightOpenBid={aiHighlightOpenBid}
                isBiddingOpen={isBiddingOpen}
                members={snapshot.members}
                onBidAction={async (teamId, increment) => {
                  setBidTeamId(teamId);
                  return handleBid(increment, teamId);
                }}
                roomCode={snapshot.room.code}
                teams={localTeams}
              />
            )}

            {/* Recent bids & purchases */}
            <div className="panel">
              <h3 style={{ margin: "0 0 0.75rem" }}>Auction feed</h3>
              <div className="bid-log" style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
                {feedItems.length === 0 ? (
                  <div className="empty-state">No events recorded yet.</div>
                ) : (
                  feedItems.map((item) => {
                    const team = localTeams.find((t) => t.id === item.teamId);
                    const player = localPlayers.find((p) => p.id === item.playerId);
                    const teamOwner = team?.ownerUserId
                      ? memberByUserId.get(team.ownerUserId) ?? null
                      : null;
                    const ownerAvatar = team ? (
                      <UserAvatar
                        avatarUrl={teamOwner?.avatarUrl}
                        name={teamOwner?.displayName ?? teamOwner?.email ?? team.name}
                        size={18}
                        teamName={team.name}
                        teamShortCode={team.shortCode}
                        userId={teamOwner?.userId ?? team.id}
                      />
                    ) : null;
                    
                    if (item.type === "UNSOLD") {
                      return (
                        <div className="bid-row" key={item.id} style={{ background: "rgba(255, 77, 109, 0.12)", borderLeft: "3px solid var(--danger)", paddingLeft: "0.5rem" }}>
                          Unsold: <strong>{player?.name ?? "Unknown player"}</strong>
                        </div>
                      );
                    }

                    if (item.type === "SOLD") {
                      return (
                        <div className="bid-row" key={item.id} style={{ background: "rgba(34, 152, 92, 0.1)", borderLeft: "3px solid var(--success)", paddingLeft: "0.5rem", display: "flex", alignItems: "center", gap: "0.45rem", flexWrap: "wrap" }}>
                          {ownerAvatar}
                          <span>
                            Sold: <strong>{player?.name ?? "Unknown player"}</strong>
                            {" bought by "}
                            <strong style={{ color: "var(--success)" }} title={team?.name}>
                              {team ? `${team.shortCode} · ${team.name}` : "?"}
                            </strong>
                            {" for "}
                            <strong>{formatCurrencyShort(item.amount)}</strong>
                          </span>
                        </div>
                      );
                    }
                    
                    return (
                      <div className="bid-row" key={item.id} style={{ display: "flex", alignItems: "center", gap: "0.45rem", flexWrap: "wrap" }}>
                        {ownerAvatar}
                        <span>
                          <strong title={team?.name}>{team?.shortCode ?? "?"}</strong>
                          {" bid "}
                          <strong>{formatCurrencyShort(item.amount)}</strong>
                          {" for "}
                          {player?.name ?? "Unknown player"}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Trades */}
            <TradePanel
              currentUserId={snapshot.user?.id ?? null}
              isAdmin={isAdmin}
              members={snapshot.members}
              playerCards={snapshot.playerCards}
              players={localPlayers}
              roomCode={snapshot.room.code}
              squads={localSquads}
              teams={localTeams}
              trades={localTrades}
            />
          </div>
        </div>

        {/* BOTTOM BID BAR — non-admin players */}
        {showPlayerBidBar && (
          <footer className="auction-bottom-bar">
            {bidError && (
              <div className="auction-bid-error" role="alert">
                {bidError}
              </div>
            )}

            <div className="auction-bottom-controls">
              {bidBarTeams.length > 1 && (
                <select
                  className="select auction-team-select"
                  value={bidTeamId}
                  onChange={(e) => setBidTeamId(e.target.value)}
                >
                  {bidBarTeams.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.shortCode} ({formatCurrencyShort(t.purseRemaining)})
                    </option>
                  ))}
                </select>
              )}

              {myOwnedTeam && isLive && currentPlayer && (
                <button
                  className="button ghost auction-skip-btn"
                  disabled={
                    skipVotePending ||
                    localAuctionState.skipVoteTeamIds.includes(myOwnedTeam.id)
                  }
                  onClick={() => void handleSkipVote()}
                  title="Vote to skip this player"
                  type="button"
                >
                  {localAuctionState.skipVoteTeamIds.includes(myOwnedTeam.id)
                    ? `Skip voted (${localAuctionState.skipVoteTeamIds.length}/${localTeams.length})`
                    : skipVotePending
                    ? "Voting..."
                    : `Skip (${localAuctionState.skipVoteTeamIds.length}/${localTeams.length})`}
                </button>
              )}

              <div className="auction-bid-btn-row">
                {isFirstBid ? (
                  <StarBorder
                    as="button"
                    backgroundColor="var(--flame)"
                    borderColor="rgba(253, 230, 138, 0.45)"
                    className="bid-button-lg"
                    clickPulse
                    color="#fde68a"
                    disabled={
                      !isBiddingOpen ||
                      !currentPlayer ||
                      !selectedTeam ||
                      selectedTeam.purseRemaining < (currentPlayer?.basePrice ?? 0) ||
                      bidPending
                    }
                    duration={4.2}
                    hover="lap"
                    onClick={() => void handleBid(undefined)}
                    radius={14}
                    stars={4}
                    style={
                      aiHighlightOpenBid
                        ? {
                            boxShadow: "0 0 0 2px rgba(56, 189, 248, 0.8), 0 0 22px rgba(245, 184, 65, 0.45)",
                          }
                        : undefined
                    }
                    textColor="var(--ink-on-primary)"
                    thickness={1.2}
                    trailColor="#7dd3fc"
                    type="button"
                  >
                    {bidPending ? (
                      <span aria-hidden="true" className="btn-spinner" />
                    ) : (
                      `Open ${currentPlayer ? formatCurrencyShort(currentPlayer.basePrice) : ""}`
                    )}
                  </StarBorder>
                ) : (
                  allowedIncrements.map((inc) => {
                    const nextAmount = (currentBid ?? 0) + inc;
                    const canAfford = selectedTeam
                      ? selectedTeam.purseRemaining >= nextAmount
                      : false;
                    return (
                      <StarBorder
                        as="button"
                        key={inc}
                        backgroundColor={isLeading ? "var(--leading-bg)" : "var(--flame)"}
                        borderColor={isLeading ? "var(--leading)" : "rgba(253, 230, 138, 0.45)"}
                        className={`bid-button-lg${isLeading ? " leading" : ""}`}
                        clickPulse
                        color={isLeading ? "#34d399" : "#fde68a"}
                        disabled={
                          !isBiddingOpen || !currentPlayer || isLeading || !canAfford || bidPending
                        }
                        duration={4.2}
                        hover="lap"
                        onClick={() => void handleBid(inc)}
                        radius={14}
                        stars={4}
                        style={
                          aiHighlightedIncrement === inc
                            ? {
                                boxShadow:
                                  "0 0 0 2px rgba(56, 189, 248, 0.8), 0 0 22px rgba(245, 184, 65, 0.45)",
                              }
                            : undefined
                        }
                        textColor={isLeading ? "var(--leading-ink)" : "var(--ink-on-primary)"}
                        thickness={1.2}
                        title={`Bid ${formatCurrencyShort(nextAmount)}`}
                        trailColor="#7dd3fc"
                        type="button"
                      >
                        {bidPending ? (
                          <span aria-hidden="true" className="btn-spinner" />
                        ) : (
                          `+${formatIncrement(inc)}`
                        )}
                      </StarBorder>
                    );
                  })
                )}
              </div>
            </div>
          </footer>
        )}
      </div>
    </>
  );
}
