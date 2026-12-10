import type { AuctionSnapshot } from "@/lib/domain/types";
import { fetchSnapshotFromWorker, isLiveWorkerEnabled } from "@/lib/server/live-worker";
import { cacheGet, cacheSet, TTL } from "@/lib/server/redis";
import { getRedisAuctionSnapshot } from "@/lib/server/redis-auction";
import { auctionLiveKey, getAuctionStateOnly, getRoomEntities } from "@/lib/server/room";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

export type AuctionLiveSnapshot = Pick<
  AuctionSnapshot,
  "auctionState" | "bids" | "players" | "roundInterests" | "squads" | "teams"
> & {
  roomTimerSeconds: number;
  serverTime: number;
};

// The auction screen reads only these keys from players.stats. Season totals can
// be large and would otherwise be re-sent to every client after every bid.
const LIVE_STAT_KEYS = ["franchise", "team", "ipl_team"] as const;

function slimStats(stats: Record<string, unknown> | null) {
  if (!stats) return null;
  const slim: Record<string, unknown> = {};
  for (const key of LIVE_STAT_KEYS) {
    if (stats[key] !== undefined) slim[key] = stats[key];
  }
  return slim;
}

// Single-flight: concurrent requests for the same room share one DB load.
// ponytail: per server instance only; a Redis lock if instances multiply.
const inFlight = new Map<string, Promise<AuctionLiveSnapshot | null>>();

export async function getAuctionLiveSnapshot(
  roomId: string,
  roomTimerSeconds: number,
  options: { minVersion?: number } = {},
): Promise<AuctionLiveSnapshot | null> {
  if (isLiveWorkerEnabled()) {
    const workerSnap = await fetchSnapshotFromWorker(roomId);
    if (workerSnap) {
      return { ...workerSnap, roomTimerSeconds, serverTime: Date.now() };
    }
  }

  const cached = await cacheGet<AuctionLiveSnapshot>(auctionLiveKey(roomId));
  const minVersion = options.minVersion ?? 0;
  if (cached && cached.auctionState.version >= minVersion) {
    return { ...cached, roomTimerSeconds, serverTime: Date.now() };
  }

  // A load that started before the wanted version existed cannot satisfy it,
  // so the version is part of the key.
  const flightKey = `${roomId}:${minVersion}`;
  let pending = inFlight.get(flightKey);
  if (!pending) {
    pending = loadSnapshot(roomId, roomTimerSeconds, minVersion).finally(() =>
      inFlight.delete(flightKey),
    );
    inFlight.set(flightKey, pending);
  }
  return pending;
}

async function loadSnapshot(
  roomId: string,
  roomTimerSeconds: number,
  minVersion = 0,
): Promise<AuctionLiveSnapshot | null> {
  const admin = getSupabaseAdminClient();
  const [entities, redisSnap, bidResult, interestResult] = await Promise.all([
    getRoomEntities(roomId, false),
    getRedisAuctionSnapshot(roomId),
    admin
      .from("bids")
      .select("*")
      .eq("room_id", roomId)
      .order("created_at", { ascending: false })
      .limit(12),
    admin
      .from("round_interests")
      .select("round, team_id, player_id")
      .eq("room_id", roomId),
  ]);

  let auctionState = redisSnap?.auctionState ?? entities.auctionState;
  if (minVersion > 0 && (!auctionState || auctionState.version < minVersion)) {
    auctionState = await getAuctionStateOnly(roomId);
  }

  if (!auctionState) return null;

  const bids =
    redisSnap && (redisSnap.dirty || redisSnap.bids.length > 0)
      ? redisSnap.bids.map((bid) => ({
          id: bid.id,
          roomId: bid.roomId,
          playerId: bid.playerId,
          teamId: bid.teamId,
          amount: bid.amount,
          createdAt: bid.createdAt,
          createdBy: bid.createdBy,
        }))
      : (bidResult.data ?? []).map((row) => ({
          id: String(row.id),
          roomId: String(row.room_id),
          playerId: String(row.player_id),
          teamId: String(row.team_id),
          amount: Number(row.amount),
          createdAt: String(row.created_at),
          createdBy: String(row.created_by),
        }));

  const snapshot: AuctionLiveSnapshot = {
    auctionState,
    bids,
    players: entities.players.map((player) => ({ ...player, stats: slimStats(player.stats) })),
    roundInterests: (interestResult.data ?? []).map((row) => ({
      round: Number((row as Record<string, unknown>).round),
      teamId: String((row as Record<string, unknown>).team_id),
      playerId: String((row as Record<string, unknown>).player_id),
    })),
    roomTimerSeconds,
    serverTime: Date.now(),
    squads: entities.squads,
    teams: entities.teams,
  };

  await cacheSet(auctionLiveKey(roomId), snapshot, TTL.AUCTION_LIVE);
  return snapshot;
}
