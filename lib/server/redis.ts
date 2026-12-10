/**
 * Redis client singleton with graceful degradation.
 * If REDIS_URL is not set or Redis is unreachable, all cache operations
 * are no-ops — the app continues to work without caching.
 */

import Redis from "ioredis";

// TTLs in seconds
export const TTL = {
  SCORECARD: 7 * 24 * 60 * 60,  // 7 days — completed match data never changes
  MATCH_LIST: 30 * 60,           // 30 minutes — new matches added during season
  SERIES_ID: 60 * 60,            // 1 hour — series structure rarely changes
  ROOM: 30,                      // 30 seconds — live auction data
  AUCTION_LIVE: 5,                // 5 seconds - live auction bridge (explicitly invalidated on mutations)
  LEADERBOARD: 60,               // 1 minute
} as const;

declare global {
  // eslint-disable-next-line no-var
  var __redis: Redis | null | undefined;
}

function createRedisClient(): Redis | null {
  const url = process.env.REDIS_URL;
  if (!url) return null;

  // Do NOT set lazyConnect or enableOfflineQueue:false. Together or alone they
  // reject the first command on a new connection ("Stream isn't writeable"), so
  // a cache clear after a bid is silently lost on every cold start/reconnect.
  // commandTimeout keeps a dead Redis from hanging a request.
  const client = new Redis(url, {
    maxRetriesPerRequest: 1,
    connectTimeout: 5_000,
    commandTimeout: 1_000,
  });

  client.on("error", (err) => {
    // Swallow — graceful degradation, don't crash the app
    console.warn("[redis] connection error:", err.message);
  });

  return client;
}

function getRedis(): Redis | null {
  if (process.env.NODE_ENV === "production") {
    // In production, create once per process
    if (global.__redis === undefined) {
      global.__redis = createRedisClient();
    }
    return global.__redis ?? null;
  }

  // In development, reuse across hot reloads
  if (!global.__redis) {
    global.__redis = createRedisClient();
  }
  return global.__redis;
}

let lastWarnAt = 0;

// A dead Redis must cost one timeout per window, not one per call: with the
// offline queue on, every command would otherwise wait up to commandTimeout.
const SKIP_AFTER_FAILURE_MS = 10_000;
let skipUntil = 0;
// Cache clears that could not be sent. Applied before the next cache use, so a
// short outage cannot leave stale data behind.
const pendingDeletes = new Set<string>();

// Cache failures are survivable but must not be invisible. At most one a minute.
function markCacheFailure(op: string, error: unknown) {
  skipUntil = Date.now() + SKIP_AFTER_FAILURE_MS;
  if (Date.now() - lastWarnAt < 60_000) return;
  lastWarnAt = Date.now();
  console.warn(`[redis] ${op} failed:`, error instanceof Error ? error.message : error);
}

/** The client, or null when there is none or it is failing. */
async function usableRedis(): Promise<Redis | null> {
  const redis = getRedis();
  if (!redis || Date.now() < skipUntil) return null;
  if (pendingDeletes.size === 0) return redis;

  const keys = [...pendingDeletes];
  try {
    await redis.del(...keys);
    keys.forEach((key) => pendingDeletes.delete(key));
    return redis;
  } catch (error) {
    markCacheFailure("del", error);
    return null;
  }
}

/**
 * Get a cached JSON value. Returns null on miss or Redis error.
 */
export async function cacheGet<T>(key: string): Promise<T | null> {
  const redis = await usableRedis();
  if (!redis) return null;
  try {
    const val = await redis.get(key);
    if (!val) return null;
    return JSON.parse(val) as T;
  } catch (error) {
    markCacheFailure("get", error);
    return null;
  }
}

/**
 * Set a JSON value with TTL. Silently fails on Redis error.
 */
export async function cacheSet(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  const redis = await usableRedis();
  if (!redis) return;
  try {
    await redis.set(key, JSON.stringify(value), "EX", ttlSeconds);
  } catch (error) {
    markCacheFailure("set", error); // cache is best-effort
  }
}

/**
 * Fetch-or-cache helper. Runs `fn` if key is not in cache, stores the result.
 */
export async function withCache<T>(
  key: string,
  ttlSeconds: number,
  fn: () => Promise<T>,
): Promise<T> {
  const cached = await cacheGet<T>(key);
  if (cached !== null) return cached;

  const result = await fn();
  await cacheSet(key, result, ttlSeconds);
  return result;
}

/**
 * Delete one or more cache keys (e.g. after accepting a match).
 */
export async function cacheDel(...keys: string[]): Promise<void> {
  if (!getRedis()) return;
  keys.forEach((key) => pendingDeletes.add(key));
  await usableRedis(); // sends everything pending
}

// ── live auction signals ─────────────────────────────────────────────────────
// Publishing and the clock lock use their own connection and ignore the cache's
// circuit breaker: a large snapshot write that times out must not stop events,
// and commands queued behind it would wait as long as it does.

declare global {
  // eslint-disable-next-line no-var
  var __redisSignal: Redis | undefined;
}

/** The signal connection, or null without Redis or while it is known to be down. */
function signalRedis(): Redis | null {
  const redis = getRedis();
  if (!redis) return null;
  if (!global.__redisSignal) {
    global.__redisSignal = redis.duplicate();
    global.__redisSignal.on("error", (error) => console.warn("[redis] signal:", error.message));
  }
  // Once it is reconnecting, a command would only wait out its timeout.
  const { status } = global.__redisSignal;
  return status === "reconnecting" || status === "close" || status === "end"
    ? null
    : global.__redisSignal;
}

/** Pub/sub send for the live auction sockets. A failure is logged, not thrown. */
export async function publish(channel: string, message: string): Promise<void> {
  try {
    await signalRedis()?.publish(channel, message);
  } catch (error) {
    console.warn("[redis] publish failed:", error instanceof Error ? error.message : error);
  }
}

/** True for the first caller to take the key. Without Redis, everyone is first. */
export async function claimOnce(key: string, ttlMs: number): Promise<boolean> {
  const redis = signalRedis();
  if (!redis) return true;
  try {
    return (await redis.set(key, "1", "PX", ttlMs, "NX")) === "OK";
  } catch (error) {
    console.warn("[redis] claim failed:", error instanceof Error ? error.message : error);
    return true;
  }
}

/**
 * A second connection: a subscribed connection cannot run other commands. No
 * command timeout, so a subscribe waits for the connection instead of failing.
 *
 * No ready check: SUBSCRIBE can be written before the check's INFO, which a
 * subscribed connection refuses. ioredis then drops the connection, and messages
 * are lost.
 */
export function isRedisLiveAuctionEnabled(): boolean {
  return Boolean(process.env.REDIS_URL) && process.env.REDIS_LIVE_AUCTION !== "0";
}

/** Command Redis connection for atomic live-bidding scripts, ignoring cache circuit-breaker. */
export function getLiveCommandRedis(): Redis | null {
  return getRedis();
}

export function createSubscriber(): Redis | null {
  const redis = getRedis();
  if (!redis) return null;
  const subscriber = redis.duplicate({
    commandTimeout: undefined,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });
  subscriber.on("error", (error) => console.warn("[redis] subscriber:", error.message));
  return subscriber;
}
