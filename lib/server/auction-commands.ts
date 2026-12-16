/**
 * The auction actions. The HTTP routes and the live socket both call these after
 * they identify the user. Each returns the response body as soon as the database
 * has committed; `settled` is the cache clear and the live event.
 */
import {
  buildPausedAuctionState,
  buildResumedAuctionState,
  getNextBidAmount,
  MAX_AUCTION_ROUNDS,
  resolveExpiredAuction,
  shuffleItems,
  validateBidPlacement,
} from "@/lib/domain/auction";
import { AppError } from "@/lib/domain/errors";
import type { LiveEvent, LiveSale } from "@/lib/domain/realtime";
import type { BidInput } from "@/lib/domain/schemas";
import type { Room, RoomMember } from "@/lib/domain/types";
import { isMissingColumnError, omitOptionalColumns } from "@/lib/server/auction-state";
import { emitLiveEvent } from "@/lib/server/live-bus";
import { forwardCommandToWorker, isLiveWorkerEnabled } from "@/lib/server/live-worker";
import { reorderPlayersSafely } from "@/lib/server/player-order";
import { isRedisLiveAuctionEnabled } from "@/lib/server/redis";
import {
  claimAdvanceInRedis,
  clearRedisAuctionKeys,
  flushRedisAuctionToDb,
  getRedisAuctionState,
  pauseAuctionInRedis,
  placeBidInRedis,
  releaseAdvanceLockInRedis,
  voteSkipInRedis,
} from "@/lib/server/redis-auction";
import {
  findRoomByCode,
  getAuctionStateOnly,
  getRoomEntities,
  getRoomTeams,
  invalidateRoomCache,
  mapAuctionState,
  mapPlayer,
  mapTeam,
  requireRoomMember,
  requireRoomMemberCached,
} from "@/lib/server/room";
import { isMissingRpc } from "@/lib/server/rpc";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

export interface Committed<T> {
  body: T;
  settled: Promise<unknown>;
}

/** Players, teams and auction state, loaded ahead of a sale. */
export type RoomEntities = Awaited<ReturnType<typeof getRoomEntities>>;

function done<T>(body: T): Committed<T> {
  return { body, settled: Promise.resolve() };
}

/**
 * Deliver first, then clear the cache: screens must not wait for it. Every
 * action raises the version, so no reader takes an older snapshot for new.
 * `source` is the socket that acted; it gets the reply instead of the event.
 */
function commit<T>(
  body: T,
  room: { id: string; code?: string },
  event: LiveEvent,
  source?: unknown,
  scope: "live" | "all" = "all",
  keepRedisLive = false,
): Committed<T> {
  const sent = emitLiveEvent(room.id, event, source);
  const cleared = invalidateRoomCache(room.id, room.code, {
    quiet: true,
    scope,
    keepRedisLive,
  });
  return { body, settled: Promise.all([sent, cleared]) };
}

// ── bid ─────────────────────────────────────────────────────────────────────

// Map RPC raise-exception messages back to AppError codes that
// `lib/server/api.ts → toClientMessage` will surface verbatim instead of
// masking as "Something went wrong." Each match must correspond to an
// entry in the safePassthrough set in api.ts.
function mapRpcErrorToCode(message: string): string {
  const m = message.toLowerCase();
  if (m.includes("highest bidder cannot bid again")) return "DUPLICATE_BID";
  if (m.includes("squad is already full")) return "SQUAD_FULL";
  if (m.includes("bidding time has ended")) return "TIMER_EXPIRED";
  if (m.includes("auction is not live")) return "INVALID_PHASE";
  if (m.includes("auction has not started")) return "INVALID_PHASE";
  if (m.includes("invalid bid increment")) return "INVALID_INCREMENT";
  if (m.includes("does not have enough purse")) return "LOW_PURSE";
  if (m.includes("you can only bid for your own team")) return "TEAM_ACCESS_DENIED";
  if (m.includes("team was not found")) return "TEAM_NOT_FOUND";
  if (m.includes("room was not found")) return "ROOM_NOT_FOUND";
  if (m.includes("join this room")) return "ROOM_ACCESS_DENIED";
  if (m.includes("no player is currently on the block")) return "NO_ACTIVE_PLAYER";
  if (m.includes("no active player is available")) return "NO_PLAYER";
  if (m.includes("auction state changed")) return "VERSION_CONFLICT";
  if (m.includes("price changed")) return "PRICE_CHANGED";
  if (m.includes("player is closed")) return "PLAYER_CHANGED";
  return "BID_RPC_FAILED";
}

export interface BidResult {
  amount: number;
  expiresAt: string | null;
  timerSeconds?: number;
  version: number;
}

export async function placeBid({
  code,
  userId,
  input,
  room: knownRoom,
  source,
  mark = () => {},
}: {
  code: string;
  userId: string;
  input: BidInput;
  room?: Room;
  source?: unknown;
  mark?: (step: string) => void;
}): Promise<Committed<BidResult>> {
  const roomPromise = knownRoom
    ? Promise.resolve(knownRoom)
    : findRoomByCode(code).catch(() => null);

  if (isLiveWorkerEnabled()) {
    const { room, member } = await requireRoomMemberCached(code, userId);
    const body = await forwardCommandToWorker<BidResult>(room.id, {
      command: "bid",
      userId,
      isAdmin: member.isAdmin,
      body: input,
    });
    return done(body);
  }

  if (isRedisLiveAuctionEnabled()) {
    const room = await roomPromise;
    if (room) {
      const redisBid = await placeBidInRedis({
        roomId: room.id,
        timerSeconds: room.timerSeconds,
        userId,
        teamId: input.teamId,
        increment: input.increment,
        expectedPlayerId: input.expectedPlayerId,
        expectedAmount: input.expectedAmount,
      });
      mark("placeBidRedis");

      if (redisBid) {
        const body: BidResult = {
          amount: redisBid.amount,
          expiresAt: redisBid.expiresAt,
          timerSeconds: redisBid.timerSeconds,
          version: redisBid.version,
        };
        const event: LiveEvent = {
          type: "bid",
          bid: {
            playerId: redisBid.playerId,
            teamId: input.teamId,
            amount: redisBid.amount,
            expiresAt: redisBid.expiresAt,
            timerSeconds: redisBid.timerSeconds ?? room.timerSeconds,
            version: body.version,
          },
        };
        return commit(body, { id: room.id }, event, source, "live");
      }
    }
  }

  const admin = getSupabaseAdminClient();
  // Room id/timer come from the 1h room cache, fetched alongside the RPC so
  // they add no latency. The RPC re-checks the room itself.
  const { data, error } = await admin.rpc("place_auction_bid", {
    p_room_code: code,
    p_user_id: userId,
    p_team_id: input.teamId,
    p_increment: input.increment ?? null,
    p_expected_player_id: input.expectedPlayerId ?? null,
    p_expected_amount: input.expectedAmount ?? null,
  });
  mark("placeAuctionBidRpc");

  let body: BidResult;
  let roomId: string | undefined;
  let playerId = input.expectedPlayerId;

  if (error) {
    // Only surface intentional business-rule errors raised by place_auction_bid directly.
    // Missing functions OR older schema/type mismatches fall back cleanly to placeBidWithoutRpc.
    const mappedCode = mapRpcErrorToCode(error.message ?? "");
    const isBusinessRuleRejection = mappedCode !== "BID_RPC_FAILED" && !isMissingRpc(error);
    if (isBusinessRuleRejection) {
      const message = /auction state changed/i.test(error.message)
        ? "Auction state changed: someone bid first. Check the new price and bid again."
        : error.message || "Bid failed.";
      throw new AppError(message, 400, mappedCode);
    }

    const fallback = await placeBidWithoutRpc({ admin, userId, code, input, mark });
    body = fallback.body;
    roomId = fallback.roomId;
    playerId = fallback.playerId;
  } else {
    const raw = Array.isArray(data) ? data[0] : data;
    const result = (raw ?? null) as Record<string, unknown> | null;
    const rpcAmount = Number(
      result?.amount ?? result?.current_bid ?? result?.new_amount ?? result?.bid_amount,
    );
    const rpcVersion = Number(result?.version ?? result?.new_version);
    const rpcExpiresAt = result?.expires_at ? String(result.expires_at) : null;

    if (
      result &&
      Number.isFinite(rpcAmount) &&
      rpcAmount > 0 &&
      Number.isFinite(rpcVersion) &&
      rpcExpiresAt
    ) {
      const room = await roomPromise;
      mark("roomForCache");
      roomId = room?.id;
      body = {
        amount: rpcAmount,
        expiresAt: rpcExpiresAt,
        timerSeconds: room?.timerSeconds,
        version: rpcVersion,
      };
    } else {
      console.warn("[placeBid] RPC returned incomplete bid payload, running fallback:", result);
      const fallback = await placeBidWithoutRpc({ admin, userId, code, input, mark });
      body = fallback.body;
      roomId = fallback.roomId;
      playerId = fallback.playerId;
    }
  }

  if (!roomId) return done(body);

  const event: LiveEvent =
    playerId && body.expiresAt && body.timerSeconds
      ? {
          type: "bid",
          bid: {
            playerId,
            teamId: input.teamId,
            amount: body.amount,
            expiresAt: body.expiresAt,
            timerSeconds: body.timerSeconds,
            version: body.version,
          },
        }
      : { type: "changed" };

  return commit(body, { id: roomId }, event, source, "live");
}

async function placeBidWithoutRpc({
  admin,
  userId,
  code,
  input,
  mark,
}: {
  admin: ReturnType<typeof getSupabaseAdminClient>;
  userId: string;
  code: string;
  input: BidInput;
  mark: (step: string) => void;
}) {
  const { teamId, increment, expectedPlayerId, expectedAmount } = input;
  const { room, member } = await requireRoomMember(code, userId);
  mark("requireRoomMember");

  const [{ data: auctionRow }, { data: teamRow }, { count: teamSquadCount }] = await Promise.all([
    admin.from("auction_state").select("*").eq("room_id", room.id).maybeSingle(),
    admin.from("teams").select("*").eq("id", teamId).eq("room_id", room.id).maybeSingle(),
    admin
      .from("squad")
      .select("id", { count: "exact", head: true })
      .eq("room_id", room.id)
      .eq("team_id", teamId),
  ]);
  mark("initialQueries");

  if (!auctionRow) {
    throw new AppError("Auction has not started yet.", 400, "NO_AUCTION_STATE");
  }

  const auctionState = mapAuctionState(auctionRow as Record<string, unknown>);

  const { data: playerRow } = await admin
    .from("players")
    .select("*")
    .eq("id", auctionState.currentPlayerId ?? "")
    .maybeSingle();
  mark("playerQuery");

  const currentPlayer = playerRow ? mapPlayer(playerRow as Record<string, unknown>) : null;
  const team = teamRow ? mapTeam(teamRow as Record<string, unknown>) : null;

  if (!currentPlayer) {
    throw new AppError("No active player is available for bidding.", 400, "NO_PLAYER");
  }

  if (!team) {
    throw new AppError("Team was not found.", 404, "TEAM_NOT_FOUND");
  }

  if (team.ownerUserId && !member.isAdmin && team.ownerUserId !== userId) {
    throw new AppError(
      "You can only bid for your own team unless you are an admin.",
      403,
      "TEAM_ACCESS_DENIED",
    );
  }

  if (expectedPlayerId && auctionState.currentPlayerId !== expectedPlayerId) {
    throw new AppError("That player is closed. Check the new player and bid again.", 409, "PLAYER_CHANGED");
  }

  // Price first, step second: a race loser at the 1 Cr line otherwise read
  // "Invalid bid increment" (their step became too small) instead of the real reason.
  if (
    expectedAmount !== undefined &&
    increment !== undefined &&
    auctionState.currentBid !== null &&
    auctionState.currentBid + increment !== expectedAmount
  ) {
    throw new AppError("The price changed. Check the new price and bid again.", 409, "PRICE_CHANGED");
  }

  const { nextExpiresAt } = validateBidPlacement({
    room,
    auctionState,
    team,
    teamSquadCount: teamSquadCount ?? 0,
    now: new Date(),
    increment,
  });

  const nextBidAmount = getNextBidAmount(currentPlayer, auctionState, increment);

  if (expectedAmount !== undefined && nextBidAmount !== expectedAmount) {
    throw new AppError("The price changed. Check the new price and bid again.", 409, "PRICE_CHANGED");
  }

  if (team.purseRemaining < nextBidAmount) {
    throw new AppError("Team does not have enough purse for this bid.", 400, "LOW_PURSE");
  }

  const { data: updatedState, error: updateError } = await admin
    .from("auction_state")
    .update({
      current_bid: nextBidAmount,
      current_team_id: team.id,
      expires_at: nextExpiresAt,
      version: auctionState.version + 1,
      last_event: "NEW_BID",
    })
    .eq("room_id", room.id)
    .eq("version", auctionState.version)
    .select("*")
    .maybeSingle();
  mark("auctionStateUpdate");

  if (updateError) {
    throw new AppError(updateError.message, 500, "BID_UPDATE_FAILED");
  }

  if (!updatedState) {
    throw new AppError(
      "Someone bid first. Check the new price and bid again.",
      409,
      "VERSION_CONFLICT",
    );
  }

  const { error: bidError } = await admin.from("bids").insert({
    room_id: room.id,
    player_id: currentPlayer.id,
    team_id: team.id,
    amount: nextBidAmount,
    created_by: userId,
  });
  mark("bidInsert");

  if (bidError) {
    console.warn("[placeBidWithoutRpc] bid log insert failed:", bidError.message);
  }

  const body: BidResult = {
    amount: nextBidAmount,
    expiresAt: nextExpiresAt,
    timerSeconds: room.timerSeconds,
    version: Number(updatedState.version),
  };

  return { roomId: room.id, playerId: currentPlayer.id, body };
}

// ── close the lot ───────────────────────────────────────────────────────────

export type AdvanceResult =
  | LiveSale
  | { noop: true; phase: string; round: number; playerId: string | null; version: number };

export async function advanceAuction({
  room,
  isAdmin,
  expectedPlayerId,
  expectedVersion,
  auto = false,
  prepared,
  source,
}: {
  room: Room;
  isAdmin: boolean;
  expectedPlayerId?: string;
  expectedVersion?: number;
  /** An automatic call. It must never cut a running timer short. */
  auto?: boolean;
  /** Loaded ahead by the server clock. The version guard rejects it if stale. */
  prepared?: RoomEntities;
  source?: unknown;
}): Promise<Committed<AdvanceResult>> {
  if (isLiveWorkerEnabled()) {
    const body = await forwardCommandToWorker<AdvanceResult>(room.id, {
      command: "advance",
      userId: "http-caller",
      isAdmin,
      body: { expectedPlayerId, expectedVersion, auto },
    });
    return {
      body,
      settled: invalidateRoomCache(room.id, room.code, { quiet: true, scope: "all", keepWorkerSync: true }),
    };
  }

  const admin = getSupabaseAdminClient();
  let claimedInRedis = false;
  let auctionState = null as Awaited<ReturnType<typeof getAuctionStateOnly>>;

  if (isRedisLiveAuctionEnabled()) {
    const claim = await claimAdvanceInRedis({
      roomId: room.id,
      expectedPlayerId,
      expectedVersion,
      forceResolution: isAdmin && !auto,
    });
    if (claim.status === "NOOP") {
      return done({
        noop: true,
        phase: claim.phase,
        round: claim.round,
        playerId: claim.playerId,
        version: claim.version,
      });
    }
    if (claim.status === "CLAIMED") {
      claimedInRedis = true;
      auctionState = claim.state;
    }
  }

  try {
    if (!auctionState) {
      // Read the one-row state first: most callers lose the race and stop here,
      // without loading players and teams.
      auctionState = prepared?.auctionState ?? (await getAuctionStateOnly(room.id));
    }

    if (!auctionState) {
      throw new AppError("Auction has not started yet.", 400, "NO_AUCTION_STATE");
    }

    const alreadyAdvanced =
      (expectedPlayerId && auctionState.currentPlayerId !== expectedPlayerId) ||
      (expectedVersion !== undefined && auctionState.version !== expectedVersion);

    if (alreadyAdvanced || auctionState.phase !== "LIVE") {
      // Any non-LIVE phase (PAUSED / ROUND_END / COMPLETED / WAITING) or a stale
      // player/version means another actor already handled this — return a no-op
      // so the client just refreshes instead of surfacing a generic error.
      if (claimedInRedis) {
        await releaseAdvanceLockInRedis(room.id);
      }
      return done({
        noop: true,
        phase: auctionState.phase,
        round: auctionState.currentRound,
        playerId: auctionState.currentPlayerId,
        version: auctionState.version,
      });
    }

    const { players, teams } = prepared ?? (await getRoomEntities(room.id, true));

    const resolution = resolveExpiredAuction({
      room,
      auctionState,
      players,
      now: new Date(),
      // Only an admin's deliberate click may cut the timer short; an admin tab's
      // automatic call must not, even if that tab's state is stale.
      forceResolution: isAdmin && !auto,
    });

    if (claimedInRedis) {
      await flushRedisAuctionToDb(room.id);
    }

    const finish = async (version: number) => {
      await clearRedisAuctionKeys(room.id);
      const sale: LiveSale = {
        expiresAt: resolution.expiresAt,
        phase: resolution.nextPhase,
        previousPlayerId: resolution.currentPlayer.id,
        previousPlayerStatus: resolution.sold ? "SOLD" : "UNSOLD",
        round: resolution.nextRound,
        playerId: resolution.nextPlayerId,
        version,
        winningBid: resolution.sold ? auctionState!.currentBid : null,
        winningTeamId: resolution.sold ? auctionState!.currentTeamId : null,
      };
      return commit(sale, room, { type: "sale", sale }, source, "all", true);
    };

    // One transaction (migration 015): sale, purse, squad and next player.
    const { data: rpcRows, error: rpcError } = await admin.rpc("resolve_auction_player", {
      p_room_id: room.id,
      p_expected_version: auctionState.version,
      p_next_phase: resolution.nextPhase,
      p_next_player_id: resolution.nextPlayerId,
      p_next_round: resolution.nextRound,
      p_expires_at: resolution.expiresAt,
      p_last_event: resolution.lastEvent,
    });

    if (!rpcError) {
      const row = (rpcRows as Array<{ version: number }> | null)?.[0];
      if (!row) {
        throw new AppError("Auction state changed. Refresh and retry.", 409, "VERSION_CONFLICT");
      }
      return await finish(Number(row.version));
    }

    if (!isMissingRpc(rpcError)) {
      throw new AppError(rpcError.message, 500, "AUCTION_FINALIZE_FAILED");
    }

    // ── Fallback until migration 015 is applied (not atomic) ──

    const { data: claimState, error: claimError } = await admin
      .from("auction_state")
      .update({
        phase: "ROUND_END",
        expires_at: null,
        version: auctionState.version + 1,
        last_event: "RESOLVING_AUCTION",
      })
      .eq("room_id", room.id)
      .eq("version", auctionState.version)
      .select("*")
      .maybeSingle();

    if (claimError) {
      throw new AppError(claimError.message, 500, "AUCTION_CLAIM_FAILED");
    }

    if (!claimState) {
      throw new AppError("Auction state changed. Refresh and retry.", 409, "VERSION_CONFLICT");
    }

    if (resolution.sold) {
      const winningTeam = teams.find((team) => team.id === auctionState!.currentTeamId);

      if (!winningTeam || !auctionState.currentBid) {
        throw new AppError("Winning bid data is missing.", 500, "INVALID_SALE");
      }

      const { error: playerError } = await admin
        .from("players")
        .update({
          status: "SOLD",
          current_team_id: winningTeam.id,
          sold_price: auctionState.currentBid,
        })
        .eq("id", resolution.currentPlayer.id);

      if (playerError) {
        throw new AppError(playerError.message, 500, "PLAYER_SALE_FAILED");
      }

      const { error: teamError } = await admin
        .from("teams")
        .update({
          purse_remaining: winningTeam.purseRemaining - auctionState.currentBid,
        })
        .eq("id", winningTeam.id);

      if (teamError) {
        throw new AppError(teamError.message, 500, "PURSE_UPDATE_FAILED");
      }

      const { error: squadError } = await admin.from("squad").insert({
        room_id: room.id,
        team_id: winningTeam.id,
        player_id: resolution.currentPlayer.id,
        purchase_price: auctionState.currentBid,
        acquired_in_round: auctionState.currentRound,
      });

      if (squadError) {
        throw new AppError(squadError.message, 500, "SQUAD_INSERT_FAILED");
      }
    } else {
      const { error: playerError } = await admin
        .from("players")
        .update({
          status: "UNSOLD",
          current_team_id: null,
          sold_price: null,
        })
        .eq("id", resolution.currentPlayer.id);

      if (playerError) {
        throw new AppError(playerError.message, 500, "PLAYER_UNSOLD_FAILED");
      }
    }

    const finalUpdate = {
      phase: resolution.nextPhase,
      current_round: resolution.nextRound,
      current_player_id: resolution.nextPlayerId,
      current_bid: null,
      current_team_id: null,
      expires_at: resolution.expiresAt,
      paused_remaining_ms: null,
      skip_vote_team_ids: [],
      version: Number(claimState.version) + 1,
      last_event: resolution.lastEvent,
    };

    let { data: finalState, error: finalError } = await admin
      .from("auction_state")
      .update(finalUpdate)
      .eq("room_id", room.id)
      .eq("version", claimState.version)
      .select("*")
      .maybeSingle();

    if (finalError && isMissingColumnError(finalError.message)) {
      const retry = await admin
        .from("auction_state")
        .update(omitOptionalColumns(finalUpdate))
        .eq("room_id", room.id)
        .eq("version", claimState.version)
        .select("*")
        .maybeSingle();
      finalState = retry.data;
      finalError = retry.error;
    }

    if (finalError) {
      throw new AppError(finalError.message, 500, "AUCTION_FINALIZE_FAILED");
    }

    if (!finalState) {
      throw new AppError("Final auction update conflicted. Refresh the room.", 409, "VERSION_CONFLICT");
    }

    return await finish(Number(finalState.version));
  } catch (error) {
    if (claimedInRedis) {
      await releaseAdvanceLockInRedis(room.id);
    }
    throw error;
  }
}

// ── shared state reads and writes ───────────────────────────────────────────

async function requireAuctionState(roomId: string) {
  const auctionState = await getAuctionStateOnly(roomId);
  if (!auctionState) {
    throw new AppError("Auction has not started yet.", 400, "NO_AUCTION_STATE");
  }
  return auctionState;
}

/** Update the auction row only if nobody changed it since it was read. */
async function updateAuctionState(
  roomId: string,
  version: number,
  values: Record<string, unknown>,
  failureCode: string,
) {
  const admin = getSupabaseAdminClient();
  const run = (next: Record<string, unknown>) =>
    admin
      .from("auction_state")
      .update(next)
      .eq("room_id", roomId)
      .eq("version", version)
      .select("*")
      .maybeSingle();

  let { data, error } = await run(values);
  if (error && isMissingColumnError(error.message)) {
    ({ data, error } = await run(omitOptionalColumns(values)));
  }
  if (error) {
    throw new AppError(error.message, 500, failureCode);
  }
  if (!data) {
    throw new AppError("Auction state changed. Refresh and retry.", 409, "VERSION_CONFLICT");
  }
  return data as Record<string, unknown>;
}

// ── pause and resume ────────────────────────────────────────────────────────

function timerFields(row: Record<string, unknown>) {
  return {
    expiresAt: (row.expires_at as string | null | undefined) ?? null,
    lastEvent: (row.last_event as string | null | undefined) ?? null,
    pausedRemainingMs: (row.paused_remaining_ms as number | null | undefined) ?? null,
    phase: String(row.phase),
    version: Number(row.version),
  };
}

export async function pauseAuction({ room, source }: { room: Room; source?: unknown }) {
  if (isLiveWorkerEnabled()) {
    const body = await forwardCommandToWorker<{ paused: boolean } & Record<string, unknown>>(room.id, {
      command: "pause",
      userId: "admin",
      isAdmin: true,
    });
    return {
      body,
      settled: invalidateRoomCache(room.id, room.code, { quiet: true, scope: "all", keepWorkerSync: true }),
    };
  }

  const redisPaused = await pauseAuctionInRedis(room.id, room.timerSeconds);
  if (redisPaused) {
    const { pausedState, bids } = redisPaused;
    const admin = getSupabaseAdminClient();
    const unpersistedBids = bids
      .filter((bid) => !bid.persisted)
      .reverse()
      .map((bid) => ({
        id: bid.id,
        room_id: bid.roomId,
        player_id: bid.playerId,
        team_id: bid.teamId,
        amount: bid.amount,
        created_at: bid.createdAt,
        created_by: bid.createdBy,
      }));

    let row: Record<string, unknown> | null = null;
    try {
      if (unpersistedBids.length > 0) {
        await admin
          .from("bids")
          .upsert(unpersistedBids, { onConflict: "id", ignoreDuplicates: true });
      }

      const pauseValues = {
        phase: "PAUSED",
        current_bid: pausedState.currentBid,
        current_team_id: pausedState.currentTeamId,
        expires_at: null,
        paused_remaining_ms: pausedState.pausedRemainingMs,
        skip_vote_team_ids: pausedState.skipVoteTeamIds,
        version: pausedState.version,
        last_event: "AUCTION_PAUSED",
      };

      let { data, error } = await admin
        .from("auction_state")
        .update(pauseValues)
        .eq("room_id", room.id)
        .lte("version", pausedState.version)
        .select("*")
        .maybeSingle();

      if (error && isMissingColumnError(error.message)) {
        ({ data, error } = await admin
          .from("auction_state")
          .update(omitOptionalColumns(pauseValues))
          .eq("room_id", room.id)
          .lte("version", pausedState.version)
          .select("*")
          .maybeSingle());
      }

      if (error) {
        throw new AppError(error.message, 500, "AUCTION_PAUSE_FAILED");
      }
      row = data as Record<string, unknown> | null;
    } catch (error) {
      await clearRedisAuctionKeys(room.id);
      throw error;
    }

    await clearRedisAuctionKeys(room.id);
    const committedState = row ? mapAuctionState(row as Record<string, unknown>) : pausedState;
    return commit(
      {
        paused: true,
        expiresAt: committedState.expiresAt,
        lastEvent: committedState.lastEvent,
        pausedRemainingMs: committedState.pausedRemainingMs,
        phase: committedState.phase,
        version: committedState.version,
      },
      room,
      { type: "state", state: committedState },
      source,
      "all",
      true,
    );
  }

  await flushRedisAuctionToDb(room.id);
  const auctionState = await requireAuctionState(room.id);
  const nextState = buildPausedAuctionState(auctionState, new Date());
  const row = await updateAuctionState(
    room.id,
    auctionState.version,
    {
      phase: nextState.phase,
      expires_at: nextState.expiresAt,
      paused_remaining_ms: nextState.pausedRemainingMs,
      version: auctionState.version + 1,
      last_event: nextState.lastEvent,
    },
    "AUCTION_PAUSE_FAILED",
  );
  await clearRedisAuctionKeys(room.id);
  return commit(
    { paused: true, ...timerFields(row) },
    room,
    { type: "state", state: mapAuctionState(row) },
    source,
    "all",
    true,
  );
}

export async function resumeAuction({ room, source }: { room: Room; source?: unknown }) {
  if (isLiveWorkerEnabled()) {
    const body = await forwardCommandToWorker<{ resumed: boolean } & Record<string, unknown>>(room.id, {
      command: "resume",
      userId: "admin",
      isAdmin: true,
    });
    return {
      body,
      settled: invalidateRoomCache(room.id, room.code, { quiet: true, scope: "all", keepWorkerSync: true }),
    };
  }

  await flushRedisAuctionToDb(room.id);
  const auctionState = await requireAuctionState(room.id);
  const nextState = buildResumedAuctionState(room, auctionState, new Date());
  const row = await updateAuctionState(
    room.id,
    auctionState.version,
    {
      phase: nextState.phase,
      expires_at: nextState.expiresAt,
      paused_remaining_ms: null,
      version: auctionState.version + 1,
      last_event: nextState.lastEvent,
    },
    "AUCTION_RESUME_FAILED",
  );
  await clearRedisAuctionKeys(room.id);
  return commit(
    { resumed: true, ...timerFields(row) },
    room,
    { type: "state", state: mapAuctionState(row) },
    source,
    "all",
    true,
  );
}

// ── skip vote ───────────────────────────────────────────────────────────────

export async function voteSkip({
  room,
  member,
  userId,
  teamId,
  source,
}: {
  room: Room;
  member: RoomMember;
  userId: string;
  teamId: string;
  source?: unknown;
}) {
  if (isLiveWorkerEnabled()) {
    const body = await forwardCommandToWorker<Record<string, unknown>>(room.id, {
      command: "skip",
      userId,
      isAdmin: member.isAdmin,
      body: { teamId },
    });
    return done(body);
  }

  if (isRedisLiveAuctionEnabled()) {
    const skipped = await voteSkipInRedis({
      roomId: room.id,
      timerSeconds: room.timerSeconds,
      userId,
      teamId,
    });
    if (skipped) {
      if (skipped.alreadyVoted) {
        return done({ voted: true, alreadyVoted: true });
      }
      const freshState = await getRedisAuctionState(room.id);
      if (freshState) {
        return commit(
          {
            expiresAt: skipped.expiresAt,
            voted: true,
            voteCount: skipped.voteCount,
            total: skipped.total,
            allVoted: skipped.allVoted,
            version: skipped.version,
          },
          { id: room.id },
          { type: "state", state: freshState },
          source,
          "live",
        );
      }
    }
  }

  const admin = getSupabaseAdminClient();

  const [teams, auctionState] = await Promise.all([
    getRoomTeams(room.id),
    requireAuctionState(room.id),
  ]);

  // Players may only vote for their own team; admins can vote for any team
  if (!member.isAdmin) {
    const team = teams.find((t) => t.id === teamId);
    if (!team) {
      throw new AppError("Team not found.", 404, "TEAM_NOT_FOUND");
    }
    if (team.ownerUserId !== userId) {
      throw new AppError("You can only vote to skip for your own team.", 403, "TEAM_ACCESS_DENIED");
    }
  }

  if (auctionState.phase !== "LIVE") {
    throw new AppError("Auction is not live.", 400, "INVALID_PHASE");
  }

  if (!auctionState.currentPlayerId) {
    throw new AppError("No active player to skip.", 400, "NO_ACTIVE_PLAYER");
  }

  // Already voted
  if (auctionState.skipVoteTeamIds.includes(teamId)) {
    return done({ voted: true, alreadyVoted: true });
  }

  const nextSkipVotes = [...auctionState.skipVoteTeamIds, teamId];
  const allVoted = member.isAdmin || nextSkipVotes.length >= teams.length;

  // If all teams voted, expire the timer immediately to trigger auto-advance
  const nextExpiresAt = allVoted ? new Date().toISOString() : auctionState.expiresAt;

  const { data, error } = await admin
    .from("auction_state")
    .update({
      skip_vote_team_ids: nextSkipVotes,
      expires_at: nextExpiresAt,
      version: auctionState.version + 1,
      last_event: allVoted ? "ALL_SKIPPED" : "SKIP_VOTED",
    })
    .eq("room_id", room.id)
    .eq("version", auctionState.version)
    .select("*")
    .maybeSingle();

  if (error) {
    throw new AppError(error.message, 500, "SKIP_VOTE_FAILED");
  }

  if (!data) {
    throw new AppError("Auction state changed. Try again.", 409, "VERSION_CONFLICT");
  }

  return commit(
    {
      expiresAt: nextExpiresAt,
      voted: true,
      voteCount: nextSkipVotes.length,
      total: teams.length,
      allVoted,
      version: Number(data.version),
    },
    { id: room.id },
    { type: "state", state: mapAuctionState(data as Record<string, unknown>) },
    source,
    "live",
  );
}

// ── rounds ──────────────────────────────────────────────────────────────────

export async function endRound({ room, source }: { room: Room; source?: unknown }) {
  if (isLiveWorkerEnabled()) {
    const body = await forwardCommandToWorker<Record<string, unknown>>(room.id, {
      command: "endRound",
      userId: "admin",
      isAdmin: true,
    });
    return {
      body,
      settled: invalidateRoomCache(room.id, room.code, { quiet: true, scope: "all", keepWorkerSync: true }),
    };
  }

  const admin = getSupabaseAdminClient();
  await flushRedisAuctionToDb(room.id);
  const auctionState = await requireAuctionState(room.id);

  if (auctionState.phase === "COMPLETED") {
    return done({ ok: true, phase: auctionState.phase as string, version: auctionState.version });
  }

  const finish = async (row: Record<string, unknown>) => {
    await clearRedisAuctionKeys(room.id);
    return commit(
      { ok: true, phase: String(row.phase), version: Number(row.version) },
      room,
      { type: "state", state: mapAuctionState(row), resync: true },
      source,
      "all",
      true,
    );
  };

  if (auctionState.phase === "ROUND_END") {
    await admin
      .from("players")
      .update({ status: "UNSOLD", current_team_id: null, sold_price: null })
      .eq("room_id", room.id)
      .eq("status", "AVAILABLE");

    const row = await updateAuctionState(
      room.id,
      auctionState.version,
      {
        phase: "COMPLETED",
        current_player_id: null,
        current_bid: null,
        current_team_id: null,
        expires_at: null,
        paused_remaining_ms: null,
        skip_vote_team_ids: [],
        version: auctionState.version + 1,
        last_event: "AUCTION_COMPLETED",
      },
      "AUCTION_COMPLETE_FAILED",
    );
    return finish(row);
  }

  // One transaction (migration 015).
  const { data: rpcRows, error: rpcError } = await admin.rpc("end_auction_round", {
    p_room_id: room.id,
    p_expected_version: auctionState.version,
    p_max_rounds: MAX_AUCTION_ROUNDS,
  });

  if (!rpcError) {
    const row = (rpcRows as Array<Record<string, unknown>> | null)?.[0];
    if (!row) {
      throw new AppError("Auction state changed. Refresh and retry.", 409, "VERSION_CONFLICT");
    }
    return finish(row);
  }

  if (!isMissingRpc(rpcError)) {
    throw new AppError(rpcError.message, 500, "AUCTION_COMPLETE_FAILED");
  }

  // ── Fallback until migration 015 is applied (not atomic) ──
  // Mark all remaining AVAILABLE players (and the current one if it was still live) as UNSOLD
  const { error: markUnsoldError } = await admin
    .from("players")
    .update({ status: "UNSOLD", current_team_id: null, sold_price: null })
    .eq("room_id", room.id)
    .eq("status", "AVAILABLE");

  if (markUnsoldError) {
    throw new AppError(markUnsoldError.message, 500, "PLAYER_UPDATE_FAILED");
  }

  // Decide: go to ROUND_END (so members can submit interest for the next round)
  // or COMPLETED (final round, or no UNSOLD players left to carry forward).
  const { data: unsoldRows, error: unsoldError } = await admin
    .from("players")
    .select("id")
    .eq("room_id", room.id)
    .eq("status", "UNSOLD");

  if (unsoldError) {
    throw new AppError(unsoldError.message, 500, "PLAYER_COUNT_FAILED");
  }

  const hasUnsold = (unsoldRows ?? []).length > 0;
  const atMaxRound = auctionState.currentRound >= MAX_AUCTION_ROUNDS;
  const goToRoundEnd = hasUnsold && !atMaxRound;

  const row = await updateAuctionState(
    room.id,
    auctionState.version,
    {
      phase: goToRoundEnd ? "ROUND_END" : "COMPLETED",
      current_player_id: null,
      current_bid: null,
      current_team_id: null,
      expires_at: null,
      paused_remaining_ms: null,
      skip_vote_team_ids: [],
      version: auctionState.version + 1,
      last_event: goToRoundEnd ? "ROUND_END" : "AUCTION_COMPLETED",
    },
    "AUCTION_COMPLETE_FAILED",
  );

  return finish(row);
}

export async function startNextRound({
  room,
  playerIds,
  source,
}: {
  room: Room;
  playerIds: string[];
  source?: unknown;
}) {
  if (isLiveWorkerEnabled()) {
    const body = await forwardCommandToWorker<Record<string, unknown>>(room.id, {
      command: "nextRound",
      userId: "admin",
      isAdmin: true,
      body: { playerIds },
    });
    return {
      body,
      settled: invalidateRoomCache(room.id, room.code, { quiet: true, scope: "all", keepWorkerSync: true }),
    };
  }

  const admin = getSupabaseAdminClient();
  const auctionState = await requireAuctionState(room.id);

  if (auctionState.phase !== "ROUND_END") {
    throw new AppError("Auction is not at round end.", 400, "INVALID_PHASE");
  }

  const nextRound = auctionState.currentRound + 1;

  if (nextRound > MAX_AUCTION_ROUNDS) {
    throw new AppError(
      `Auction already ran the maximum of ${MAX_AUCTION_ROUNDS} rounds. Complete the auction and finish remaining moves via trades.`,
      400,
      "MAX_ROUNDS_REACHED",
    );
  }

  const requestedPlayerIds = Array.from(new Set(playerIds));
  const { data: teamRows, error: teamError } = await admin
    .from("teams")
    .select("id, owner_user_id")
    .eq("room_id", room.id);

  if (teamError) {
    throw new AppError(teamError.message, 500, "TEAM_FETCH_FAILED");
  }

  const ownedTeamIds = (teamRows ?? [])
    .filter((team) => team.owner_user_id)
    .map((team) => String(team.id));

  let eligiblePlayerIds = requestedPlayerIds;
  if (ownedTeamIds.length > 0) {
    const { data: interestRows, error: interestError } = await admin
      .from("round_interests")
      .select("player_id")
      .eq("room_id", room.id)
      .eq("round", nextRound)
      .in("team_id", ownedTeamIds);

    if (interestError) {
      throw new AppError(interestError.message, 500, "ROUND_INTEREST_FETCH_FAILED");
    }

    eligiblePlayerIds = Array.from(
      new Set((interestRows ?? []).map((row) => String(row.player_id))),
    );
  }

  if (eligiblePlayerIds.length === 0) {
    throw new AppError(
      ownedTeamIds.length > 0
        ? "No team owner selections have been submitted for the next round yet."
        : "Select at least one player for the next round.",
      400,
      "NO_PLAYERS",
    );
  }

  const { data: selectedPlayers, error: selectedPlayersError } = await admin
    .from("players")
    .select("id, order_index")
    .eq("room_id", room.id)
    .eq("status", "UNSOLD")
    .in("id", eligiblePlayerIds);

  if (selectedPlayersError) {
    throw new AppError(selectedPlayersError.message, 500, "PLAYER_FETCH_FAILED");
  }

  if ((selectedPlayers ?? []).length === 0) {
    throw new AppError("No unsold players found for next round.", 400, "NO_PLAYERS");
  }

  const shuffledSelectedPlayers = shuffleItems(selectedPlayers ?? []);
  const selectedPlayerIds = shuffledSelectedPlayers.map((player) => String(player.id));
  const expiresAt = new Date(Date.now() + room.timerSeconds * 1000).toISOString();

  const finish = async (row: Record<string, unknown>) => {
    await clearRedisAuctionKeys(room.id);
    return commit(
      {
        round: nextRound,
        expiresAt,
        playerId: selectedPlayerIds[0],
        selectedPlayerIds,
        version: Number(row.version),
      },
      room,
      { type: "state", state: mapAuctionState(row), resync: true },
      source,
      "all",
      true,
    );
  };

  // One transaction (migration 015): reorder, reactivate, start.
  const { data: rpcRows, error: rpcError } = await admin.rpc("start_next_round", {
    p_room_id: room.id,
    p_expected_version: auctionState.version,
    p_player_ids: selectedPlayerIds,
    p_expires_at: expiresAt,
  });

  if (!rpcError) {
    const row = (rpcRows as Array<Record<string, unknown>> | null)?.[0];
    if (!row) {
      throw new AppError("Auction state changed. Refresh and retry.", 409, "VERSION_CONFLICT");
    }
    return finish(row);
  }

  if (!isMissingRpc(rpcError)) {
    throw new AppError(rpcError.message, 500, "STATE_UPDATE_FAILED");
  }

  // ── Fallback until migration 015 is applied (not atomic) ──
  await reorderPlayersSafely(
    room.id,
    shuffledSelectedPlayers.map((player) => ({
      id: String(player.id),
      orderIndex: Number(player.order_index),
    })),
  );

  // Reset selected players back to AVAILABLE
  const { error: playerError } = await admin
    .from("players")
    .update({ status: "AVAILABLE" })
    .in("id", selectedPlayerIds)
    .eq("room_id", room.id);

  if (playerError) {
    throw new AppError(playerError.message, 500, "PLAYER_RESET_FAILED");
  }

  const firstPlayer = shuffledSelectedPlayers[0] ?? null;

  if (!firstPlayer) {
    throw new AppError("No players found for next round.", 400, "NO_PLAYERS");
  }

  const row = await updateAuctionState(
    room.id,
    auctionState.version,
    {
      phase: "LIVE",
      current_round: nextRound,
      current_player_id: firstPlayer.id,
      current_bid: null,
      current_team_id: null,
      expires_at: expiresAt,
      paused_remaining_ms: null,
      skip_vote_team_ids: [],
      version: auctionState.version + 1,
      last_event: "ROUND_STARTED",
    },
    "STATE_UPDATE_FAILED",
  );

  return finish(row);
}
