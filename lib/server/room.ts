import { AppError } from "@/lib/domain/errors";
import type {
  AuctionState,
  Player,
  Room,
  RoomMember,
  SquadEntry,
  Team,
  Trade,
} from "@/lib/domain/types";
import { getRoomChannelName } from "@/lib/domain/realtime";
import { emitLiveEvent } from "@/lib/server/live-bus";
import {
  fetchSnapshotFromWorker,
  isLiveWorkerEnabled,
  notifyWorkerRoomSync,
} from "@/lib/server/live-worker";
import { TTL, withCache, cacheDel } from "@/lib/server/redis";
import { clearRedisAuctionKeys, getRedisAuctionState } from "@/lib/server/redis-auction";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

// ── Cache key helpers (exported for mutation-side invalidation) ───────────────
export const roomCodeKey = (code: string) =>
  `room:code:${code.toUpperCase()}`;
export const roomEntitiesKey = (roomId: string) =>
  `room:entities:${roomId}`;
export const roomMembersKey = (roomId: string) =>
  `room:members:${roomId}`;
export const auctionLiveKey = (roomId: string) =>
  `room:auction-live:${roomId}`;
export const roomCardsKey = (roomId: string) =>
  `room:cards:${roomId}`;

/**
 * Invalidate every room-level cache. Call after ANY write to teams, players,
 * squad, auction_state, room_members or round_interests.
 *
 * It also tells the live auction screens to reload. `quiet` is for a caller that
 * sends its own, more exact event for the change.
 */
async function broadcastRoomRefresh(code: string) {
  try {
    const admin = getSupabaseAdminClient();
    const channel = admin.channel(getRoomChannelName(code.toUpperCase()));
    await channel.httpSend("ROOM_PAGE_REFRESH", { ts: Date.now() }, { timeout: 1200 });
    void admin.removeChannel(channel);
  } catch (error) {
    console.warn("[realtime] room broadcast failed:", error instanceof Error ? error.message : error);
  }
}

export async function invalidateRoomCache(
  roomId: string,
  code?: string,
  {
    quiet = false,
    scope = "all",
    keepRedisLive = false,
    keepWorkerSync = false,
  }: {
    quiet?: boolean;
    scope?: "live" | "all";
    keepRedisLive?: boolean;
    keepWorkerSync?: boolean;
  } = {},
) {
  const keys =
    scope === "live"
      ? [auctionLiveKey(roomId)]
      : [roomEntitiesKey(roomId), roomMembersKey(roomId), auctionLiveKey(roomId), roomCardsKey(roomId)];
  if (code && scope === "all") keys.push(roomCodeKey(code));
  await Promise.all([
    cacheDel(...keys),
    scope === "all" && !keepRedisLive ? clearRedisAuctionKeys(roomId) : Promise.resolve(),
    scope === "all" && !keepWorkerSync ? notifyWorkerRoomSync(roomId) : Promise.resolve(),
    // After the clear: a screen that reloads now must not get the old snapshot.
    !quiet ? emitLiveEvent(roomId, { type: "changed" }) : Promise.resolve(),
    code && scope === "all" ? broadcastRoomRefresh(code) : Promise.resolve(),
  ]);
}

function unwrapJoinedUser(row: Record<string, unknown>) {
  const joined = row.users;

  if (Array.isArray(joined)) {
    return (joined[0] ?? null) as Record<string, unknown> | null;
  }

  return (joined ?? null) as Record<string, unknown> | null;
}

function unwrapJoinedRoom(row: Record<string, unknown>) {
  const joined = row.rooms;

  if (Array.isArray(joined)) {
    return (joined[0] ?? null) as Record<string, unknown> | null;
  }

  return (joined ?? null) as Record<string, unknown> | null;
}

export function mapRoom(row: Record<string, unknown>): Room {
  return {
    id: String(row.id),
    code: String(row.code),
    name: String(row.name),
    purse: Number(row.purse),
    squadSize: Number(row.squad_size),
    timerSeconds: Number(row.timer_seconds),
    bidIncrement: Number(row.bid_increment),
    retentionLimit: Number(row.retention_limit ?? 0),
    ownerId: String(row.owner_id),
    createdAt: String(row.created_at),
  };
}

export function mapMember(row: Record<string, unknown>): RoomMember {
  const joinedUser = unwrapJoinedUser(row);

  return {
    roomId: String(row.room_id),
    userId: String(row.user_id),
    email: (joinedUser?.email as string | null | undefined) ?? null,
    displayName: (joinedUser?.display_name as string | null | undefined) ?? null,
    avatarUrl: (joinedUser?.avatar_url as string | null | undefined) ?? null,
    isAdmin: Boolean(row.is_admin),
    isPlayer: Boolean(row.is_player),
  };
}

export function mapTeam(row: Record<string, unknown>): Team {
  return {
    id: String(row.id),
    roomId: String(row.room_id),
    name: String(row.name),
    shortCode: String(row.short_code),
    purseRemaining: Number(row.purse_remaining),
    squadLimit: Number(row.squad_limit),
    ownerUserId: (row.owner_user_id as string | null | undefined) ?? null,
    createdAt: String(row.created_at),
  };
}

export function mapPlayer(row: Record<string, unknown>): Player {
  return {
    id: String(row.id),
    roomId: String(row.room_id),
    name: String(row.name),
    role: String(row.role),
    nationality: (row.nationality as string | null | undefined) ?? null,
    basePrice: Number(row.base_price),
    status: row.status as Player["status"],
    stats: (row.stats as Record<string, unknown> | null | undefined) ?? null,
    orderIndex: Number(row.order_index),
    currentTeamId: (row.current_team_id as string | null | undefined) ?? null,
    soldPrice: (row.sold_price as number | null | undefined) ?? null,
    statusChangedAt: (row.status_changed_at as string | null | undefined) ?? null,
  };
}

export function mapAuctionState(row: Record<string, unknown>): AuctionState {
  return {
    roomId: String(row.room_id),
    phase: row.phase as AuctionState["phase"],
    currentRound: Number(row.current_round),
    currentPlayerId: (row.current_player_id as string | null | undefined) ?? null,
    currentBid: (row.current_bid as number | null | undefined) ?? null,
    currentTeamId: (row.current_team_id as string | null | undefined) ?? null,
    expiresAt: (row.expires_at as string | null | undefined) ?? null,
    pausedRemainingMs: (row.paused_remaining_ms as number | null | undefined) ?? null,
    skipVoteTeamIds: (row.skip_vote_team_ids as string[] | null | undefined) ?? [],
    version: Number(row.version),
    lastEvent: (row.last_event as string | null | undefined) ?? null,
  };
}

export function mapSquadEntry(row: Record<string, unknown>): SquadEntry {
  return {
    id: String(row.id),
    roomId: String(row.room_id),
    teamId: String(row.team_id),
    playerId: String(row.player_id),
    purchasePrice: Number(row.purchase_price),
    acquiredInRound: Number(row.acquired_in_round),
    isRetained: row.is_retained === true,
    createdAt: String(row.created_at),
  };
}

export function mapTrade(row: Record<string, unknown>): Trade {
  return {
    id: String(row.id),
    roomId: String(row.room_id),
    teamAId: String(row.team_a_id),
    teamBId: String(row.team_b_id),
    playersFromA: (row.players_from_a as string[] | null | undefined) ?? [],
    playersFromB: (row.players_from_b as string[] | null | undefined) ?? [],
    cashFromA: Number(row.cash_from_a),
    cashFromB: Number(row.cash_from_b),
    status: row.status as Trade["status"],
    initiatedBy: String(row.initiated_by),
    approvedBy: (row.approved_by as string | null | undefined) ?? null,
    executedAt: (row.executed_at as string | null | undefined) ?? null,
    createdAt: String(row.created_at),
  };
}

export async function findRoomByCode(code: string) {
  return withCache(roomCodeKey(code), TTL.SERIES_ID /* 1hr */, async () => {
    const admin = getSupabaseAdminClient();
    const { data, error } = await admin
      .from("rooms")
      .select("*")
      .eq("code", code.toUpperCase())
      .maybeSingle();

    if (error) throw new AppError(error.message, 500, "ROOM_FETCH_FAILED");
    if (!data) throw new AppError("Room was not found.", 404, "ROOM_NOT_FOUND");

    return mapRoom(data as Record<string, unknown>);
  });
}

export async function getRoomMember(roomId: string, userId: string) {
  const admin = getSupabaseAdminClient();
  const { data, error } = await admin
    .from("room_members")
    .select("room_id, user_id, is_admin, is_player, users(email, display_name, avatar_url)")
    .eq("room_id", roomId)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    throw new AppError(error.message, 500, "MEMBER_FETCH_FAILED");
  }

  return data ? mapMember(data as Record<string, unknown>) : null;
}

// rooms!inner(*), not a list of columns: a list missed retention_limit, so a re-auction room
// looked like a normal room to every admin route (Excel import ran as an auction result, saves
// were refused). Naming the new column instead breaks every room route on a database without
// migration 023. "*" gives mapRoom what the database has.
export async function requireRoomMember(code: string, userId: string) {
  const admin = getSupabaseAdminClient();
  const { data, error } = await admin
    .from("room_members")
    .select(
      "room_id, user_id, is_admin, is_player, users(email, display_name, avatar_url), rooms!inner(*)",
    )
    .eq("user_id", userId)
    .eq("rooms.code", code.toUpperCase())
    .maybeSingle();

  if (error) {
    throw new AppError(error.message, 500, "MEMBER_FETCH_FAILED");
  }

  const room = data ? unwrapJoinedRoom(data as Record<string, unknown>) : null;
  const member = data ? mapMember(data as Record<string, unknown>) : null;

  if (!member || !room) {
    throw new AppError("Join this room before accessing it.", 403, "ROOM_ACCESS_DENIED");
  }

  return {
    room: mapRoom(room),
    member,
  };
}

/**
 * Membership check for the high-frequency auction state poll only. A removed
 * member can still READ for up to 30s, so never use this on a write path.
 */
export async function requireRoomMemberCached(code: string, userId: string) {
  return withCache(`member:${code.toUpperCase()}:${userId}`, 30, () =>
    requireRoomMember(code, userId),
  );
}

export async function requireRoomAdmin(code: string, userId: string) {
  const { room, member } = await requireRoomMember(code, userId);

  if (!member.isAdmin) {
    throw new AppError("Only room admins can perform this action.", 403, "ADMIN_REQUIRED");
  }

  return {
    room,
    member,
  };
}

export async function getAuctionStateOnly(roomId: string) {
  if (isLiveWorkerEnabled()) {
    const workerSnap = await fetchSnapshotFromWorker(roomId);
    if (workerSnap?.auctionState) {
      return workerSnap.auctionState;
    }
  }

  const redisState = await getRedisAuctionState(roomId);
  if (redisState) {
    return redisState;
  }

  const admin = getSupabaseAdminClient();
  const { data, error } = await admin
    .from("auction_state")
    .select("*")
    .eq("room_id", roomId)
    .maybeSingle();

  if (error) {
    throw new AppError(error.message, 500, "AUCTION_FETCH_FAILED");
  }

  return data ? mapAuctionState(data as Record<string, unknown>) : null;
}

export async function getRoomTeams(roomId: string) {
  const admin = getSupabaseAdminClient();
  const { data, error } = await admin
    .from("teams")
    .select("*")
    .eq("room_id", roomId)
    .order("created_at");

  if (error) {
    throw new AppError(error.message, 500, "TEAM_FETCH_FAILED");
  }

  return (data ?? []).map((row) => mapTeam(row as Record<string, unknown>));
}

export async function getRoomEntities(roomId: string, bypassCache = false) {
  const fetch = async () => {
    const admin = getSupabaseAdminClient();
    const [
      { data: teamRows, error: teamError },
      { data: playerRows, error: playerError },
      { data: auctionRow, error: auctionError },
      { data: squadRows, error: squadError },
    ] = await Promise.all([
      admin.from("teams").select("*").eq("room_id", roomId).order("created_at"),
      admin.from("players").select("*").eq("room_id", roomId).order("order_index"),
      admin.from("auction_state").select("*").eq("room_id", roomId).maybeSingle(),
      admin.from("squad").select("*").eq("room_id", roomId),
    ]);

    if (teamError) throw new AppError(teamError.message, 500, "TEAM_FETCH_FAILED");
    if (playerError) throw new AppError(playerError.message, 500, "PLAYER_FETCH_FAILED");
    if (auctionError) throw new AppError(auctionError.message, 500, "AUCTION_FETCH_FAILED");
    if (squadError) throw new AppError(squadError.message, 500, "SQUAD_FETCH_FAILED");

    return {
      teams: (teamRows ?? []).map((row) => mapTeam(row as Record<string, unknown>)),
      players: (playerRows ?? []).map((row) => mapPlayer(row as Record<string, unknown>)),
      auctionState: auctionRow
        ? mapAuctionState(auctionRow as Record<string, unknown>)
        : null,
      squads: (squadRows ?? []).map((row) => mapSquadEntry(row as Record<string, unknown>)),
    };
  };

  // Write paths (advance, start) pass bypassCache=true to always get fresh auction state.
  if (bypassCache) return fetch();
  return withCache(roomEntitiesKey(roomId), 15, fetch);
}

export async function listRoomMembers(roomId: string) {
  return withCache(roomMembersKey(roomId), 60 /* 60s */, async () => {
    const admin = getSupabaseAdminClient();
    const { data, error } = await admin
      .from("room_members")
      .select("room_id, user_id, is_admin, is_player, users(email, display_name, avatar_url)")
      .eq("room_id", roomId)
      .order("joined_at");

    if (error) throw new AppError(error.message, 500, "MEMBER_LIST_FAILED");

    return (data ?? []).map((row) => mapMember(row as Record<string, unknown>));
  });
}
