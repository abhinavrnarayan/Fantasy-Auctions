/**
 * The live auction sockets of this server instance.
 *
 * Commands run against the database, which stays the only authority. Their
 * results reach every screen of the room: on this instance directly, on other
 * instances through Redis. While a room has screens here, the instance also runs
 * its clock; the version guard in the database makes each sale happen once.
 */
import type Redis from "ioredis";
import type { WebSocket } from "ws";
import { z } from "zod";

import { AppError } from "@/lib/domain/errors";
import { LIVE_COMMANDS, type LiveCommand, type LiveEvent } from "@/lib/domain/realtime";
import { bidSchema, skipVoteSchema, startNextRoundSchema } from "@/lib/domain/schemas";
import type { Room, RoomMember } from "@/lib/domain/types";
import { describeError } from "@/lib/server/api";
import {
  advanceAuction,
  endRound,
  pauseAuction,
  placeBid,
  resumeAuction,
  startNextRound,
  voteSkip,
  type Committed,
  type RoomEntities,
} from "@/lib/server/auction-commands";
import { getAuctionLiveSnapshot } from "@/lib/server/auction-live";
import { liveChannel, liveInstanceId, setLocalDelivery } from "@/lib/server/live-bus";
import { claimOnce, createSubscriber } from "@/lib/server/redis";
import {
  findRoomByCode,
  getAuctionStateOnly,
  getRoomEntities,
} from "@/lib/server/room";

/** Sell this long after expiry: room for the app and database clocks to differ. */
const CLOCK_MARGIN_MS = 50;
/** Load what a sale needs this long before expiry, so only the write remains. */
const PREPARE_MS = 1_000;
/** Which instance sells. Shorter than the retry, so a failed sale is retried. */
const CLOCK_LOCK_MS = 3_000;
const CLOCK_RETRY_MS = 4_000;
// A person cannot send this fast; a stuck loop can.
const BURST = 20;
const REFILL_PER_SECOND = 10;
const OPEN = 1;

const advanceSchema = z.object({
  // The screen sends null when no player is on the block.
  expectedPlayerId: z.string().uuid().nullish(),
  expectedVersion: z.number().int().optional(),
  auto: z.boolean().optional(),
});

type Screen = {
  ws: WebSocket;
  userId: string;
  isAdmin: boolean;
  tokens: number;
  refilledAt: number;
};

type Clock = {
  version: number;
  phase: string;
  expiresAt: string | null;
  timers: Array<ReturnType<typeof setTimeout>>;
  entities: Promise<RoomEntities | undefined> | null;
};

type LiveRoom = {
  room: Room;
  screens: Set<Screen>;
  clock: Clock;
  refreshing: boolean;
  refreshAgain: boolean;
};

type Hub = { rooms: Map<string, LiveRoom>; subscriber: Redis | null };

declare global {
  var __liveHub: Hub | undefined;
}

const hub = (globalThis.__liveHub ??= { rooms: new Map(), subscriber: null });

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

function send(screen: Screen, message: unknown) {
  if (screen.ws.readyState === OPEN) screen.ws.send(JSON.stringify(message));
}

export function joinLiveRoom(
  ws: WebSocket,
  { room, userId, isAdmin = false }: { room: Room; userId: string; isAdmin?: boolean },
) {
  setLocalDelivery(deliver);
  const live = hub.rooms.get(room.id) ?? {
    room,
    screens: new Set<Screen>(),
    clock: { version: 0, phase: "WAITING", expiresAt: null, timers: [], entities: null },
    refreshing: false,
    refreshAgain: false,
  };
  live.room = room;
  hub.rooms.set(room.id, live);

  const screen: Screen = { ws, userId, isAdmin, tokens: BURST, refilledAt: Date.now() };
  live.screens.add(screen);
  // Listen before any await: a message that arrives now must not be lost.
  ws.on("message", (data) => void handleMessage(live, screen, String(data)));
  ws.on("close", () => leave(live, screen));
  ws.on("error", () => ws.terminate());
  void greet(live, screen);
}

function leave(live: LiveRoom, screen: Screen) {
  live.screens.delete(screen);
  if (live.screens.size > 0 || hub.rooms.get(live.room.id) !== live) return;
  // No screen, no clock.
  stopClock(live.clock);
  hub.rooms.delete(live.room.id);
  void hub.subscriber?.unsubscribe(liveChannel(live.room.id)).catch(() => {});
  if (hub.rooms.size === 0) {
    hub.subscriber?.disconnect();
    hub.subscriber = null;
  }
}

async function greet(live: LiveRoom, screen: Screen) {
  try {
    // Subscribe before reading, so no change falls between the two.
    await subscribe(live.room.id);
    const state = await getAuctionStateOnly(live.room.id);
    const snapshot = state
      ? await getAuctionLiveSnapshot(live.room.id, live.room.timerSeconds, {
          minVersion: state.version,
        })
      : null;
    send(screen, { t: "ready", snapshot, serverTime: Date.now() });
    if (state) setClock(live, state);
  } catch (error) {
    console.warn("[live] join failed:", reason(error));
    screen.ws.close(1011, "Could not load the room");
  }
}

async function subscribe(roomId: string) {
  if (!hub.subscriber) {
    const subscriber = createSubscriber();
    if (!subscriber) return;
    let connected = false;
    subscriber.on("message", (channel: string, payload: string) => {
      const { from, event } = JSON.parse(payload) as { from: string; event: LiveEvent };
      if (from !== liveInstanceId) deliver(channel.slice(liveChannel("").length), event);
    });
    // Messages sent while disconnected are lost: have every screen reload.
    subscriber.on("ready", () => {
      if (connected) for (const id of hub.rooms.keys()) deliver(id, { type: "changed" });
      connected = true;
    });
    hub.subscriber = subscriber;
  }
  let late = false;
  const subscribed = hub.subscriber
    .subscribe(liveChannel(roomId))
    .then(() => {
      // Events sent before this point were missed: have the screens reload.
      if (late) deliver(roomId, { type: "changed" });
    })
    .catch((error: unknown) => console.warn("[live] subscribe failed:", reason(error)));
  // A slow Redis must not hold the screen back; the subscribe stays queued.
  await Promise.race([
    subscribed,
    new Promise<void>((resolve) =>
      setTimeout(() => {
        late = true;
        resolve();
      }, 2_000),
    ),
  ]);
}

/** Send an event to this instance's screens of the room, and follow it. */
function deliver(roomId: string, event: LiveEvent, source?: unknown) {
  const live = hub.rooms.get(roomId);
  if (!live) return;
  for (const screen of live.screens) {
    if (screen !== source) send(screen, { t: "event", event });
  }
  if (event.type === "bid") {
    setClock(live, { version: event.bid.version, phase: "LIVE", expiresAt: event.bid.expiresAt });
  } else if (event.type === "sale") {
    setClock(live, event.sale);
  } else if (event.type === "state") {
    setClock(live, event.state);
  } else {
    void refresh(live);
  }
}

/** Something changed that the event did not describe: read it again. */
async function refresh(live: LiveRoom) {
  if (live.refreshing) {
    live.refreshAgain = true;
    return;
  }
  live.refreshing = true;
  try {
    do {
      live.refreshAgain = false;
      const [state, room] = await Promise.all([
        getAuctionStateOnly(live.room.id),
        findRoomByCode(live.room.code),
      ]);
      live.room = room;
      if (state && hub.rooms.get(room.id) === live) setClock(live, state);
    } while (live.refreshAgain);
  } catch (error) {
    console.warn("[live] refresh failed:", reason(error));
  } finally {
    live.refreshing = false;
  }
}

// ── clock ───────────────────────────────────────────────────────────────────

function stopClock(clock: Clock) {
  clock.timers.forEach(clearTimeout);
  clock.timers = [];
}

function setClock(
  live: LiveRoom,
  next: { version: number; phase: string; expiresAt: string | null },
) {
  const { version, phase, expiresAt } = live.clock;
  if (next.version < version) return;
  if (next.version === version && next.phase === phase && next.expiresAt === expiresAt) return;

  stopClock(live.clock);
  const clock: Clock = {
    version: next.version,
    phase: next.phase,
    expiresAt: next.expiresAt,
    timers: [],
    entities: null,
  };
  live.clock = clock;
  if (clock.phase !== "LIVE" || !clock.expiresAt || live.screens.size === 0) return;

  const wait = new Date(clock.expiresAt).getTime() + CLOCK_MARGIN_MS - Date.now();
  clock.timers.push(
    setTimeout(() => {
      clock.entities = getRoomEntities(live.room.id, true).catch(() => undefined);
    }, Math.max(0, wait - PREPARE_MS)),
    setTimeout(() => void sellExpired(live, clock), Math.max(0, wait)),
  );
}

async function sellExpired(live: LiveRoom, clock: Clock) {
  if (live.clock !== clock || live.screens.size === 0) return;
  // One instance sells. The others, and this one if it fails, look again later.
  if (await claimOnce(`auction:clock:${live.room.id}:${clock.version}`, CLOCK_LOCK_MS)) {
    try {
      const { settled } = await advanceAuction({
        room: live.room,
        isAdmin: false,
        auto: true,
        expectedVersion: clock.version,
        prepared: (await clock.entities) ?? undefined,
      });
      await settled;
    } catch (error) {
      console.warn("[live] clock:", reason(error));
    }
  }
  if (live.clock !== clock) return; // the new state set its own timers
  clock.timers.push(setTimeout(() => void checkAgain(live, clock), CLOCK_RETRY_MS));
}

async function checkAgain(live: LiveRoom, clock: Clock) {
  const state = await getAuctionStateOnly(live.room.id).catch(() => null);
  if (live.clock !== clock) return;
  if (state && state.version !== clock.version) {
    setClock(live, state);
    return;
  }
  clock.entities = null;
  await sellExpired(live, clock);
}

// ── commands ────────────────────────────────────────────────────────────────

const isCommand = (value: unknown): value is LiveCommand =>
  (LIVE_COMMANDS as readonly unknown[]).includes(value);

function takeToken(screen: Screen) {
  const now = Date.now();
  screen.tokens = Math.min(
    BURST,
    screen.tokens + ((now - screen.refilledAt) / 1_000) * REFILL_PER_SECOND,
  );
  screen.refilledAt = now;
  if (screen.tokens < 1) {
    throw new AppError("Too many actions. Wait a moment.", 429, "RATE_LIMITED");
  }
  screen.tokens -= 1;
}

async function handleMessage(live: LiveRoom, screen: Screen, text: string) {
  let message: { t?: unknown; seq?: unknown; body?: unknown };
  try {
    message = JSON.parse(text) ?? {};
  } catch {
    return;
  }
  const { t, seq, body } = message;
  if (t === "ping") {
    send(screen, { t: "pong", serverTime: Date.now() });
    return;
  }
  if (typeof seq !== "number" || !isCommand(t)) return;

  const startedAt = performance.now();
  const reply = (status: number, replyBody: unknown) =>
    send(screen, {
      t: "ack",
      seq,
      status,
      body: replyBody,
      serverMs: Math.round(performance.now() - startedAt),
    });
  try {
    takeToken(screen);
    const result = await runCommand(live, screen, t, body);
    reply(200, result.body);
    result.settled.catch((error) => console.warn(`[live] after ${t}:`, reason(error)));
  } catch (error) {
    const failed = describeError(error);
    reply(failed.status, failed.body);
  }
}

/** Membership and admin role are verified once when the WebSocket opens. */
async function runCommand(
  live: LiveRoom,
  screen: Screen,
  command: LiveCommand,
  body: unknown,
): Promise<Committed<unknown>> {
  const { room } = live;
  const { code } = room;
  const { userId, isAdmin } = screen;
  const source = screen;
  const member: RoomMember = {
    roomId: room.id,
    userId,
    email: null,
    displayName: null,
    avatarUrl: null,
    isAdmin,
    isPlayer: true,
  };

  const assertAdmin = () => {
    if (!isAdmin) {
      throw new AppError("Only room admins can perform this action.", 403, "ADMIN_REQUIRED");
    }
  };

  switch (command) {
    case "bid":
      // Redis/database checks membership and team ownership itself.
      return placeBid({ code, userId, input: bidSchema.parse(body), room, source });
    case "advance": {
      const { expectedPlayerId, expectedVersion, auto } = advanceSchema.parse(body ?? {});
      return advanceAuction({
        room,
        isAdmin,
        expectedPlayerId: expectedPlayerId ?? undefined,
        expectedVersion,
        auto,
        source,
      });
    }
    case "skip": {
      const { teamId } = skipVoteSchema.parse(body);
      return voteSkip({ room, member, userId, teamId, source });
    }
    case "nextRound": {
      assertAdmin();
      const { playerIds } = startNextRoundSchema.parse(body);
      return startNextRound({ room, playerIds, source });
    }
    case "pause":
    case "resume":
    case "endRound": {
      assertAdmin();
      const action = { pause: pauseAuction, resume: resumeAuction, endRound }[command];
      return action({ room, source });
    }
  }
}
