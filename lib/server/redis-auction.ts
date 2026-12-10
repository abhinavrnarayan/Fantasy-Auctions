import { AppError } from "@/lib/domain/errors";
import type { AuctionPhase, AuctionState, Bid } from "@/lib/domain/types";
import { getLiveCommandRedis, isRedisLiveAuctionEnabled } from "@/lib/server/redis";
import { getRoomEntities, mapAuctionState } from "@/lib/server/room";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

const REDIS_LIVE_TTL_SECONDS = 4 * 60 * 60; // 4 hours

const stateKey = (roomId: string) => `auction:live:state:${roomId}`;
const teamsKey = (roomId: string) => `auction:live:teams:${roomId}`;
const membersKey = (roomId: string) => `auction:live:members:${roomId}`;

interface RedisBidEntry extends Bid {
  persisted?: boolean;
}

interface RedisTeamMeta {
  purseRemaining: number;
  squadCount: number;
  squadLimit: number;
  ownerUserId: string | null;
}

export interface RedisAuctionSnapshot {
  auctionState: AuctionState;
  bids: RedisBidEntry[];
  timerSeconds: number;
  dirty: boolean;
}

// ── Lua scripts ─────────────────────────────────────────────────────────────

// Atomically seeds Redis only if stateKey does not exist yet.
const HYDRATE_SCRIPT = `
if redis.call("EXISTS", KEYS[1]) == 1 then
  return 0
end
local statePairs = cjson.decode(ARGV[1])
if #statePairs > 0 then
  redis.call("HSET", KEYS[1], unpack(statePairs))
end
local teamPairs = cjson.decode(ARGV[2])
if #teamPairs > 0 then
  redis.call("HSET", KEYS[2], unpack(teamPairs))
end
local memberPairs = cjson.decode(ARGV[3])
if #memberPairs > 0 then
  redis.call("HSET", KEYS[3], unpack(memberPairs))
end
local ttl = tonumber(ARGV[4])
redis.call("EXPIRE", KEYS[1], ttl)
redis.call("EXPIRE", KEYS[2], ttl)
redis.call("EXPIRE", KEYS[3], ttl)
return 1
`;

// Single-round-trip atomic bid placement matching lib/domain/auction.ts rules.
const PLACE_BID_SCRIPT = `
if redis.call("EXISTS", KEYS[1]) == 0 then
  return { -1, "MISS" }
end

local userId = ARGV[1]
local teamId = ARGV[2]
local incArg = ARGV[3]
local expectedPlayerId = ARGV[4]
local expectedAmountArg = ARGV[5]
local nowMs = tonumber(ARGV[6])
local bidId = ARGV[7]
local createdAtIso = ARGV[8]
local roomId = ARGV[9]
local ttl = tonumber(ARGV[10])

local role = redis.call("HGET", KEYS[3], userId)
if not role then
  return { 0, 403, "ROOM_ACCESS_DENIED", "Join this room before accessing it." }
end

local teamRaw = redis.call("HGET", KEYS[2], teamId)
if not teamRaw then
  return { 0, 404, "TEAM_NOT_FOUND", "Team was not found." }
end
local team = cjson.decode(teamRaw)

local phase = redis.call("HGET", KEYS[1], "phase") or ""
local resolvingUntil = tonumber(redis.call("HGET", KEYS[1], "resolvingUntil") or "0") or 0
local currentPlayerId = redis.call("HGET", KEYS[1], "currentPlayerId") or ""
local currentBidStr = redis.call("HGET", KEYS[1], "currentBid") or ""
local currentTeamId = redis.call("HGET", KEYS[1], "currentTeamId") or ""
local expiresAtMs = tonumber(redis.call("HGET", KEYS[1], "expiresAtMs") or "0") or 0
local version = tonumber(redis.call("HGET", KEYS[1], "version") or "0") or 0
local basePrice = tonumber(redis.call("HGET", KEYS[1], "basePrice") or "0") or 0
local timerSeconds = tonumber(redis.call("HGET", KEYS[1], "timerSeconds") or "15") or 15

if phase ~= "LIVE" then
  return { 0, 400, "INVALID_PHASE", "Auction is not live." }
end

if currentPlayerId == "" then
  return { 0, 400, "NO_ACTIVE_PLAYER", "No player is currently on the block." }
end

if resolvingUntil >= nowMs then
  return { 0, 409, "VERSION_CONFLICT", "Auction state changed: someone is closing this lot." }
end

if expiresAtMs <= 0 or expiresAtMs <= nowMs then
  return { 0, 400, "TIMER_EXPIRED", "Bidding time has ended for this player." }
end

if team.ownerUserId ~= nil and team.ownerUserId ~= cjson.null and team.ownerUserId ~= "" and role ~= "1" and team.ownerUserId ~= userId then
  return { 0, 403, "TEAM_ACCESS_DENIED", "You can only bid for your own team unless you are an admin." }
end

if expectedPlayerId ~= "" and currentPlayerId ~= expectedPlayerId then
  return { 0, 409, "PLAYER_CHANGED", "That player is closed. Check the new player and bid again." }
end

if currentTeamId == teamId then
  return { 0, 400, "DUPLICATE_BID", "Highest bidder cannot bid again immediately." }
end

if tonumber(team.squadCount) >= tonumber(team.squadLimit) then
  return { 0, 400, "SQUAD_FULL", "Team squad is already full." }
end

local nextBidAmount
if currentBidStr == "" then
  nextBidAmount = basePrice
else
  local currentBid = tonumber(currentBidStr)
  local allowed
  if currentBid >= 10000000 then
    allowed = { 2500000, 5000000, 10000000 }
  else
    allowed = { 1000000, 2500000, 5000000, 10000000 }
  end

  local chosen = allowed[1]
  if incArg ~= "" then
    local incNum = tonumber(incArg)
    local valid = false
    for _, v in ipairs(allowed) do
      if v == incNum then
        valid = true
        break
      end
    end
    if not valid then
      return { 0, 400, "INVALID_INCREMENT", "Invalid bid increment." }
    end
    chosen = incNum
  end
  nextBidAmount = currentBid + chosen
end

if expectedAmountArg ~= "" and nextBidAmount ~= tonumber(expectedAmountArg) then
  return { 0, 409, "PRICE_CHANGED", "The price changed. Check the new price and bid again." }
end

if tonumber(team.purseRemaining) < nextBidAmount then
  return { 0, 400, "LOW_PURSE", "Team does not have enough purse for this bid." }
end

local nextVersion = version + 1
local nextExpiresMs = nowMs + (timerSeconds * 1000)

local oldBidsRaw = redis.call("HGET", KEYS[1], "bids") or "[]"
local oldBids = cjson.decode(oldBidsRaw)
local nextBids = {
  {
    id = bidId,
    roomId = roomId,
    playerId = currentPlayerId,
    teamId = teamId,
    amount = nextBidAmount,
    createdAt = createdAtIso,
    createdBy = userId,
    persisted = false,
  }
}
for i = 1, math.min(11, #oldBids) do
  table.insert(nextBids, oldBids[i])
end

redis.call(
  "HSET", KEYS[1],
  "currentBid", tostring(nextBidAmount),
  "currentTeamId", teamId,
  "expiresAtMs", tostring(nextExpiresMs),
  "version", tostring(nextVersion),
  "lastEvent", "NEW_BID",
  "bids", cjson.encode(nextBids),
  "dirty", "1"
)

redis.call("EXPIRE", KEYS[1], ttl)
redis.call("EXPIRE", KEYS[2], ttl)
redis.call("EXPIRE", KEYS[3], ttl)

return {
  1,
  tostring(nextBidAmount),
  tostring(nextVersion),
  tostring(nextExpiresMs),
  currentPlayerId,
  tostring(timerSeconds),
}
`;

// Atomic skip vote update.
const VOTE_SKIP_SCRIPT = `
if redis.call("EXISTS", KEYS[1]) == 0 then
  return { -1, "MISS" }
end

local userId = ARGV[1]
local teamId = ARGV[2]
local nowMs = tonumber(ARGV[3])
local ttl = tonumber(ARGV[4])

local role = redis.call("HGET", KEYS[3], userId)
if not role then
  return { 0, 403, "ROOM_ACCESS_DENIED", "Join this room before accessing it." }
end

local teamRaw = redis.call("HGET", KEYS[2], teamId)
if not teamRaw then
  return { 0, 404, "TEAM_NOT_FOUND", "Team was not found." }
end
local team = cjson.decode(teamRaw)

if role ~= "1" and (team.ownerUserId == nil or team.ownerUserId == cjson.null or team.ownerUserId ~= userId) then
  return { 0, 403, "TEAM_ACCESS_DENIED", "You can only vote to skip for your own team." }
end

local phase = redis.call("HGET", KEYS[1], "phase") or ""
local currentPlayerId = redis.call("HGET", KEYS[1], "currentPlayerId") or ""
if phase ~= "LIVE" then
  return { 0, 400, "INVALID_PHASE", "Auction is not live." }
end
if currentPlayerId == "" then
  return { 0, 400, "NO_ACTIVE_PLAYER", "No active player to skip." }
end

local skipRaw = redis.call("HGET", KEYS[1], "skipVoteTeamIds") or "[]"
local skipVotes = cjson.decode(skipRaw)
for _, id in ipairs(skipVotes) do
  if id == teamId then
    return { 2, tostring(#skipVotes) }
  end
end

table.insert(skipVotes, teamId)
local teamCount = tonumber(redis.call("HLEN", KEYS[2]) or "0") or 0
local allVoted = (role == "1") or (#skipVotes >= teamCount)
local version = tonumber(redis.call("HGET", KEYS[1], "version") or "0") or 0
local nextVersion = version + 1

local currentExpiresMs = tonumber(redis.call("HGET", KEYS[1], "expiresAtMs") or "0") or 0
local nextExpiresMs = allVoted and nowMs or currentExpiresMs
local lastEvent = allVoted and "ALL_SKIPPED" or "SKIP_VOTED"
local encodedSkip = cjson.encode(skipVotes)

redis.call(
  "HSET", KEYS[1],
  "skipVoteTeamIds", encodedSkip,
  "expiresAtMs", tostring(nextExpiresMs),
  "version", tostring(nextVersion),
  "lastEvent", lastEvent,
  "dirty", "1"
)
redis.call("EXPIRE", KEYS[1], ttl)

return {
  1,
  tostring(nextExpiresMs),
  tostring(#skipVotes),
  tostring(teamCount),
  allVoted and "1" or "0",
  tostring(nextVersion),
  encodedSkip,
  lastEvent,
}
`;

// Atomically freezes a live lot in Redis so no concurrent bid can race with pause.
const PAUSE_SCRIPT = `
if redis.call("EXISTS", KEYS[1]) == 0 then
  return { -1 }
end

local nowMs = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])

local phase = redis.call("HGET", KEYS[1], "phase") or ""
if phase ~= "LIVE" then
  return { 0, 400, "INVALID_PHASE", "Auction can only be paused while live." }
end

local expiresAtMs = tonumber(redis.call("HGET", KEYS[1], "expiresAtMs") or "0") or 0
if expiresAtMs <= 0 then
  return { 0, 400, "NO_ACTIVE_TIMER", "No active timer to pause." }
end

local remainingMs = math.max(0, expiresAtMs - nowMs)
local version = tonumber(redis.call("HGET", KEYS[1], "version") or "0") or 0
local nextVersion = version + 1

redis.call(
  "HSET", KEYS[1],
  "phase", "PAUSED",
  "expiresAtMs", "0",
  "pausedRemainingMs", tostring(remainingMs),
  "version", tostring(nextVersion),
  "lastEvent", "AUCTION_PAUSED",
  "dirty", "1"
)
redis.call("EXPIRE", KEYS[1], ttl)

return { 1, tostring(remainingMs), tostring(nextVersion) }
`;

// Atomically claims a lot resolution lock so late bids and advanceAuction never race.
const CLAIM_ADVANCE_SCRIPT = `
if redis.call("EXISTS", KEYS[1]) == 0 then
  return { -1 }
end

local expectedPlayerId = ARGV[1]
local expectedVersion = ARGV[2]
local forceResolution = ARGV[3] == "1"
local nowMs = tonumber(ARGV[4])
local ttl = tonumber(ARGV[5])

local phase = redis.call("HGET", KEYS[1], "phase") or ""
local currentPlayerId = redis.call("HGET", KEYS[1], "currentPlayerId") or ""
local currentRound = tonumber(redis.call("HGET", KEYS[1], "currentRound") or "1") or 1
local version = tonumber(redis.call("HGET", KEYS[1], "version") or "0") or 0
local expiresAtMs = tonumber(redis.call("HGET", KEYS[1], "expiresAtMs") or "0") or 0
local resolvingUntil = tonumber(redis.call("HGET", KEYS[1], "resolvingUntil") or "0") or 0

if phase ~= "LIVE"
   or (expectedPlayerId ~= "" and currentPlayerId ~= expectedPlayerId)
   or (expectedVersion ~= "" and version ~= tonumber(expectedVersion)) then
  return { 2, phase, tostring(version), currentPlayerId, tostring(currentRound) }
end

if resolvingUntil >= nowMs then
  return { 0, "VERSION_CONFLICT" }
end

if not forceResolution and (expiresAtMs <= 0 or (expiresAtMs - 2000) > nowMs) then
  return { 0, "TIMER_RUNNING" }
end

redis.call("HSET", KEYS[1], "resolvingUntil", tostring(nowMs + 5000))
redis.call("EXPIRE", KEYS[1], ttl)
return { 1 }
`;

// ── helpers ─────────────────────────────────────────────────────────────────

function parseHashSnapshot(
  roomId: string,
  hash: Record<string, string>,
): RedisAuctionSnapshot | null {
  if (!hash || !hash.phase) return null;

  const expiresAtMs = Number(hash.expiresAtMs || 0);
  const pausedMsRaw = hash.pausedRemainingMs;
  const currentBidRaw = hash.currentBid;
  let skipVoteTeamIds: string[] = [];
  let bids: RedisBidEntry[] = [];
  try {
    skipVoteTeamIds = hash.skipVoteTeamIds ? (JSON.parse(hash.skipVoteTeamIds) as string[]) : [];
  } catch {
    skipVoteTeamIds = [];
  }
  try {
    bids = hash.bids ? (JSON.parse(hash.bids) as RedisBidEntry[]) : [];
  } catch {
    bids = [];
  }

  return {
    auctionState: {
      roomId,
      phase: hash.phase as AuctionPhase,
      currentRound: Number(hash.currentRound || 1),
      currentPlayerId: hash.currentPlayerId || null,
      currentBid: currentBidRaw !== undefined && currentBidRaw !== "" ? Number(currentBidRaw) : null,
      currentTeamId: hash.currentTeamId || null,
      expiresAt: expiresAtMs > 0 ? new Date(expiresAtMs).toISOString() : null,
      pausedRemainingMs:
        pausedMsRaw !== undefined && pausedMsRaw !== "" ? Number(pausedMsRaw) : null,
      skipVoteTeamIds: Array.isArray(skipVoteTeamIds) ? skipVoteTeamIds : [],
      version: Number(hash.version || 0),
      lastEvent: hash.lastEvent || null,
    },
    bids: Array.isArray(bids) ? bids : [],
    timerSeconds: Number(hash.timerSeconds || 15),
    dirty: hash.dirty === "1",
  };
}

function flattenPairs(entries: Array<[string, string]>): string[] {
  const flat: string[] = [];
  for (const [k, v] of entries) {
    flat.push(k, v);
  }
  return flat;
}

export async function getRedisAuctionSnapshot(roomId: string): Promise<RedisAuctionSnapshot | null> {
  if (!isRedisLiveAuctionEnabled()) return null;
  const redis = getLiveCommandRedis();
  if (!redis) return null;

  try {
    const hash = await redis.hgetall(stateKey(roomId));
    return parseHashSnapshot(roomId, hash);
  } catch (error) {
    console.warn("[redis-auction] read failed:", error instanceof Error ? error.message : error);
    return null;
  }
}

export async function getRedisAuctionState(roomId: string): Promise<AuctionState | null> {
  const snap = await getRedisAuctionSnapshot(roomId);
  return snap?.auctionState ?? null;
}

export async function clearRedisAuctionKeys(roomId: string): Promise<void> {
  const redis = getLiveCommandRedis();
  if (!redis) return;
  try {
    await redis.del(stateKey(roomId), teamsKey(roomId), membersKey(roomId));
  } catch (error) {
    console.warn("[redis-auction] clear failed:", error instanceof Error ? error.message : error);
  }
}

export async function releaseAdvanceLockInRedis(roomId: string): Promise<void> {
  const redis = getLiveCommandRedis();
  if (!redis) return;
  try {
    await redis.hset(stateKey(roomId), "resolvingUntil", "0");
  } catch {
    // ignore cleanup errors
  }
}

export async function ensureRedisAuctionReady(roomId: string, timerSeconds: number): Promise<boolean> {
  if (!isRedisLiveAuctionEnabled()) return false;
  const redis = getLiveCommandRedis();
  if (!redis) return false;

  const existing = await redis.exists(stateKey(roomId)).catch(() => 0);
  if (existing === 1) return true;

  const admin = getSupabaseAdminClient();
  const [entities, memberResult, bidResult] = await Promise.all([
    getRoomEntities(roomId, true),
    admin.from("room_members").select("user_id, is_admin").eq("room_id", roomId),
    admin
      .from("bids")
      .select("*")
      .eq("room_id", roomId)
      .order("created_at", { ascending: false })
      .limit(12),
  ]);

  if (!entities.auctionState) {
    throw new AppError("Auction has not started yet.", 400, "NO_AUCTION_STATE");
  }

  const state = entities.auctionState;
  const currentPlayer = entities.players.find((p) => p.id === state.currentPlayerId) ?? null;

  const squadCounts = new Map<string, number>();
  for (const entry of entities.squads) {
    squadCounts.set(entry.teamId, (squadCounts.get(entry.teamId) ?? 0) + 1);
  }

  const mappedBids: RedisBidEntry[] = (bidResult.data ?? []).map((row) => ({
    id: String(row.id),
    roomId: String(row.room_id),
    playerId: String(row.player_id),
    teamId: String(row.team_id),
    amount: Number(row.amount),
    createdAt: String(row.created_at),
    createdBy: String(row.created_by),
    persisted: true,
  }));

  const expiresAtMs = state.expiresAt ? new Date(state.expiresAt).getTime() : 0;
  const statePairs = flattenPairs([
    ["roomId", roomId],
    ["phase", state.phase],
    ["currentRound", String(state.currentRound)],
    ["currentPlayerId", state.currentPlayerId ?? ""],
    ["currentBid", state.currentBid !== null ? String(state.currentBid) : ""],
    ["currentTeamId", state.currentTeamId ?? ""],
    ["expiresAtMs", String(Number.isFinite(expiresAtMs) ? expiresAtMs : 0)],
    [
      "pausedRemainingMs",
      state.pausedRemainingMs !== null ? String(state.pausedRemainingMs) : "",
    ],
    ["skipVoteTeamIds", JSON.stringify(state.skipVoteTeamIds ?? [])],
    ["version", String(state.version)],
    ["lastEvent", state.lastEvent ?? ""],
    ["basePrice", String(currentPlayer?.basePrice ?? 0)],
    ["timerSeconds", String(timerSeconds)],
    ["bids", JSON.stringify(mappedBids)],
    ["resolvingUntil", "0"],
    ["dirty", "0"],
  ]);

  const teamPairs = flattenPairs(
    entities.teams.map((team) => {
      const meta: RedisTeamMeta = {
        purseRemaining: team.purseRemaining,
        squadCount: squadCounts.get(team.id) ?? 0,
        squadLimit: team.squadLimit,
        ownerUserId: team.ownerUserId,
      };
      return [team.id, JSON.stringify(meta)];
    }),
  );

  const memberPairs = flattenPairs(
    (memberResult.data ?? []).map((row) => [
      String(row.user_id),
      row.is_admin ? "1" : "0",
    ]),
  );

  await redis.eval(
    HYDRATE_SCRIPT,
    3,
    stateKey(roomId),
    teamsKey(roomId),
    membersKey(roomId),
    JSON.stringify(statePairs),
    JSON.stringify(teamPairs),
    JSON.stringify(memberPairs),
    String(REDIS_LIVE_TTL_SECONDS),
  );

  return true;
}

export async function placeBidInRedis({
  roomId,
  timerSeconds,
  userId,
  teamId,
  increment,
  expectedPlayerId,
  expectedAmount,
}: {
  roomId: string;
  timerSeconds: number;
  userId: string;
  teamId: string;
  increment?: number;
  expectedPlayerId?: string;
  expectedAmount?: number;
}): Promise<{
  amount: number;
  expiresAt: string;
  timerSeconds: number;
  version: number;
  playerId: string;
} | null> {
  if (!isRedisLiveAuctionEnabled()) return null;
  const redis = getLiveCommandRedis();
  if (!redis) return null;

  const execBid = async () => {
    const now = new Date();
    return (await redis.eval(
      PLACE_BID_SCRIPT,
      3,
      stateKey(roomId),
      teamsKey(roomId),
      membersKey(roomId),
      userId,
      teamId,
      increment !== undefined ? String(increment) : "",
      expectedPlayerId ?? "",
      expectedAmount !== undefined ? String(expectedAmount) : "",
      String(now.getTime()),
      crypto.randomUUID(),
      now.toISOString(),
      roomId,
      String(REDIS_LIVE_TTL_SECONDS),
    )) as Array<string | number>;
  };

  let res: Array<string | number>;
  try {
    res = await execBid();
    if (Number(res[0]) === -1) {
      await ensureRedisAuctionReady(roomId, timerSeconds);
      res = await execBid();
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    console.warn("[redis-auction] placeBid failed, falling back:", error instanceof Error ? error.message : error);
    return null;
  }

  const ok = Number(res[0]);
  if (ok === 0) {
    throw new AppError(String(res[3] ?? "Bid failed."), Number(res[1] ?? 400), String(res[2] ?? "BID_FAILED"));
  }

  if (ok !== 1) return null;

  return {
    amount: Number(res[1]),
    version: Number(res[2]),
    expiresAt: new Date(Number(res[3])).toISOString(),
    playerId: String(res[4]),
    timerSeconds: Number(res[5]),
  };
}

export async function voteSkipInRedis({
  roomId,
  timerSeconds,
  userId,
  teamId,
}: {
  roomId: string;
  timerSeconds: number;
  userId: string;
  teamId: string;
}): Promise<
  | { alreadyVoted: true }
  | {
      alreadyVoted: false;
      expiresAt: string | null;
      voteCount: number;
      total: number;
      allVoted: boolean;
      version: number;
      skipVoteTeamIds: string[];
      lastEvent: string;
    }
  | null
> {
  if (!isRedisLiveAuctionEnabled()) return null;
  const redis = getLiveCommandRedis();
  if (!redis) return null;

  const execSkip = async () =>
    (await redis.eval(
      VOTE_SKIP_SCRIPT,
      3,
      stateKey(roomId),
      teamsKey(roomId),
      membersKey(roomId),
      userId,
      teamId,
      String(Date.now()),
      String(REDIS_LIVE_TTL_SECONDS),
    )) as Array<string | number>;

  let res: Array<string | number>;
  try {
    res = await execSkip();
    if (Number(res[0]) === -1) {
      await ensureRedisAuctionReady(roomId, timerSeconds);
      res = await execSkip();
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    console.warn("[redis-auction] voteSkip failed, falling back:", error instanceof Error ? error.message : error);
    return null;
  }

  const code = Number(res[0]);
  if (code === 0) {
    throw new AppError(String(res[3] ?? "Skip failed."), Number(res[1] ?? 400), String(res[2] ?? "SKIP_VOTE_FAILED"));
  }
  if (code === 2) {
    return { alreadyVoted: true };
  }
  if (code !== 1) return null;

  const nextExpiresMs = Number(res[1]);
  return {
    alreadyVoted: false,
    expiresAt: nextExpiresMs > 0 ? new Date(nextExpiresMs).toISOString() : null,
    voteCount: Number(res[2]),
    total: Number(res[3]),
    allVoted: String(res[4]) === "1",
    version: Number(res[5]),
    skipVoteTeamIds: JSON.parse(String(res[6])) as string[],
    lastEvent: String(res[7]),
  };
}

export async function claimAdvanceInRedis({
  roomId,
  expectedPlayerId,
  expectedVersion,
  forceResolution,
}: {
  roomId: string;
  expectedPlayerId?: string;
  expectedVersion?: number;
  forceResolution: boolean;
}): Promise<
  | { status: "CLAIMED"; state: AuctionState }
  | { status: "NOOP"; phase: string; round: number; version: number; playerId: string | null }
  | { status: "MISS" }
> {
  if (!isRedisLiveAuctionEnabled()) return { status: "MISS" };
  const redis = getLiveCommandRedis();
  if (!redis) return { status: "MISS" };

  try {
    const res = (await redis.eval(
      CLAIM_ADVANCE_SCRIPT,
      1,
      stateKey(roomId),
      expectedPlayerId ?? "",
      expectedVersion !== undefined ? String(expectedVersion) : "",
      forceResolution ? "1" : "0",
      String(Date.now()),
      String(REDIS_LIVE_TTL_SECONDS),
    )) as Array<string | number>;

    const flag = Number(res[0]);
    if (flag === -1) return { status: "MISS" };
    if (flag === 2) {
      return {
        status: "NOOP",
        phase: String(res[1] ?? "WAITING"),
        version: Number(res[2] ?? 0),
        playerId: res[3] ? String(res[3]) : null,
        round: Number(res[4] ?? 1),
      };
    }
    if (flag === 0) {
      const reason = String(res[1] ?? "VERSION_CONFLICT");
      if (reason === "TIMER_RUNNING") {
        throw new AppError("Timer has not expired yet.", 400, "TIMER_RUNNING");
      }
      throw new AppError("Auction state changed. Refresh and retry.", 409, "VERSION_CONFLICT");
    }

    const snap = await getRedisAuctionSnapshot(roomId);
    if (!snap) return { status: "MISS" };
    return { status: "CLAIMED", state: snap.auctionState };
  } catch (error) {
    if (error instanceof AppError) throw error;
    console.warn("[redis-auction] claimAdvance failed:", error instanceof Error ? error.message : error);
    return { status: "MISS" };
  }
}

/**
 * Persists any uncommitted Redis live state (bids, skip votes, timer, version)
 * to Postgres so DB transactions (resolve_auction_player, end_auction_round,
 * pause, squad drops) always see the exact latest bids and version.
 */
export async function pauseAuctionInRedis(
  roomId: string,
  timerSeconds: number,
): Promise<{
  pausedState: AuctionState;
  bids: RedisBidEntry[];
} | null> {
  if (!isRedisLiveAuctionEnabled()) return null;
  const redis = getLiveCommandRedis();
  if (!redis) return null;

  const execPause = async () =>
    (await redis.eval(
      PAUSE_SCRIPT,
      1,
      stateKey(roomId),
      String(Date.now()),
      String(REDIS_LIVE_TTL_SECONDS),
    )) as Array<string | number>;

  try {
    let res = await execPause();
    if (Number(res[0]) === -1) {
      await ensureRedisAuctionReady(roomId, timerSeconds);
      res = await execPause();
    }

    const flag = Number(res[0]);
    if (flag === -1) return null;
    if (flag === 0) {
      throw new AppError(
        String(res[3] ?? "Auction can only be paused while live."),
        Number(res[1] ?? 400),
        String(res[2] ?? "INVALID_PHASE"),
      );
    }

    const snap = await getRedisAuctionSnapshot(roomId);
    if (!snap) return null;
    return { pausedState: snap.auctionState, bids: snap.bids };
  } catch (error) {
    if (error instanceof AppError) throw error;
    console.warn("[redis-auction] pause failed, falling back:", error instanceof Error ? error.message : error);
    return null;
  }
}

export async function flushRedisAuctionToDb(roomId: string): Promise<AuctionState | null> {
  const snap = await getRedisAuctionSnapshot(roomId);
  if (!snap) return null;

  const state = snap.auctionState;
  if (!snap.dirty) return state;

  const admin = getSupabaseAdminClient();
  const unpersistedBids = snap.bids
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

  const stateUpdatePromise = admin
    .from("auction_state")
    .update({
      current_bid: state.currentBid,
      current_team_id: state.currentTeamId,
      expires_at: state.expiresAt,
      paused_remaining_ms: state.pausedRemainingMs,
      skip_vote_team_ids: state.skipVoteTeamIds,
      version: state.version,
      last_event: state.lastEvent,
    })
    .eq("room_id", roomId)
    .lt("version", state.version)
    .select("*")
    .maybeSingle();

  const bidsInsertPromise =
    unpersistedBids.length > 0
      ? admin.from("bids").upsert(unpersistedBids, { onConflict: "id", ignoreDuplicates: true })
      : Promise.resolve({ error: null });

  const [stateRes, bidsRes] = await Promise.all([stateUpdatePromise, bidsInsertPromise]);
  if (stateRes.error) {
    throw new AppError(stateRes.error.message, 500, "AUCTION_SYNC_FAILED");
  }
  if (bidsRes.error) {
    console.warn("[redis-auction] flush bids warning:", bidsRes.error.message);
  }

  const redis = getLiveCommandRedis();
  if (redis) {
    const persistedBids = snap.bids.map((b) => ({ ...b, persisted: true }));
    await redis
      .hset(stateKey(roomId), "dirty", "0", "bids", JSON.stringify(persistedBids))
      .catch(() => {});
  }

  if (stateRes.data) {
    return mapAuctionState(stateRes.data as Record<string, unknown>);
  }
  return state;
}
