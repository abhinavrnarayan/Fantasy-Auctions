import { DurableObject } from "cloudflare:workers";

import {
  buildPausedAuctionState,
  buildResumedAuctionState,
  getNextBidAmount,
  MAX_AUCTION_ROUNDS,
  resolveExpiredAuction,
  type RoomBundle,
  validateBidPlacement,
  WorkerError,
} from "./auction-logic";
import { verifyBearerSecret, verifyWorkerToken } from "./auth";
import {
  commitEndRoundToSupabase,
  commitResolutionToSupabase,
  commitStartNextRoundToSupabase,
  flushDirtyStateToSupabase,
  loadRoomBundleFromSupabase,
  type SupabaseEnv,
} from "./supabase";

export interface Env extends SupabaseEnv {
  AUCTION_ROOM: DurableObjectNamespace<AuctionRoomDO>;
  LIVE_WORKER_SECRET: string;
  APP_URL?: string;
}

type LiveCommand = "bid" | "skip" | "advance" | "pause" | "resume" | "endRound" | "nextRound";

const LIVE_COMMANDS = new Set<LiveCommand>([
  "bid",
  "skip",
  "advance",
  "pause",
  "resume",
  "endRound",
  "nextRound",
]);

interface SocketMeta {
  userId: string;
  isAdmin: boolean;
}

const BURST = 20;
const REFILL_PER_SECOND = 10;
const CLOCK_MARGIN_MS = 50;

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === "/health") {
      return jsonResponse({ ok: true, time: Date.now() });
    }

    // Public WebSocket upgrade route: /rooms/:code/live?token=...
    const wsMatch = pathname.match(/^\/rooms\/([^/]+)\/live$/i);
    if (wsMatch && request.method === "GET") {
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return new Response("Expected a WebSocket upgrade.", { status: 426 });
      }
      const code = decodeURIComponent(wsMatch[1]).toUpperCase();
      const token = url.searchParams.get("token") ?? "";
      const claims = await verifyWorkerToken(token, env.LIVE_WORKER_SECRET);
      if (!claims || claims.roomCode.toUpperCase() !== code) {
        return jsonResponse({ error: "Unauthorized socket token." }, 401);
      }

      const stub = env.AUCTION_ROOM.get(env.AUCTION_ROOM.idFromName(claims.roomId));
      const headers = new Headers(request.headers);
      headers.set("X-Room-Id", claims.roomId);
      headers.set("X-User-Id", claims.userId);
      headers.set("X-Is-Admin", claims.isAdmin ? "1" : "0");

      return stub.fetch(new Request(request.url, { headers, method: request.method }));
    }

    // Internal authenticated routes called by Next.js / Vercel HTTP routes
    const internalMatch = pathname.match(/^\/internal\/rooms\/([^/]+)\/(command|snapshot|sync)$/i);
    if (internalMatch) {
      if (!verifyBearerSecret(request, env.LIVE_WORKER_SECRET)) {
        return jsonResponse({ error: "Unauthorized." }, 401);
      }
      const roomId = decodeURIComponent(internalMatch[1]);
      const action = internalMatch[2].toLowerCase();
      const stub = env.AUCTION_ROOM.get(env.AUCTION_ROOM.idFromName(roomId));
      const headers = new Headers(request.headers);
      headers.set("X-Room-Id", roomId);

      return stub.fetch(
        new Request(`${url.origin}/internal/${action}`, {
          method: request.method,
          headers,
          body: request.method === "POST" ? request.body : undefined,
        }),
      );
    }

    return jsonResponse({ error: "Not found." }, 404);
  },
};

export class AuctionRoomDO extends DurableObject<Env> {
  private bundle: RoomBundle | null = null;
  private lock: Promise<void> = Promise.resolve();
  private tokensBySocket = new WeakMap<WebSocket, { tokens: number; refilledAt: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS do_kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)",
    );
  }

  private kvGet(key: string): string | null {
    const cursor = this.ctx.storage.sql.exec("SELECT v FROM do_kv WHERE k = ?", key);
    const row = cursor.toArray()[0] as { v?: string } | undefined;
    return typeof row?.v === "string" ? row.v : null;
  }

  private kvSet(key: string, value: string): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO do_kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
      key,
      value,
    );
  }

  private async withLock<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.lock;
    let release!: () => void;
    this.lock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /** The room was deleted in Supabase: drop this object's copy and its timer. */
  private async forgetRoom(): Promise<void> {
    this.bundle = null;
    this.ctx.storage.sql.exec("DELETE FROM do_kv");
    await this.ctx.storage.deleteAlarm();
  }

  private saveBundleToSql(bundle: RoomBundle): void {
    this.bundle = bundle;
    this.kvSet("bundle", JSON.stringify(bundle));
  }

  private async ensureBundle(roomIdHint?: string): Promise<RoomBundle> {
    if (this.bundle) return this.bundle;

    const stored = this.kvGet("bundle");
    if (stored) {
      this.bundle = JSON.parse(stored) as RoomBundle;
      return this.bundle;
    }

    const roomId = roomIdHint || this.kvGet("roomId");
    if (!roomId) {
      throw new WorkerError("Room ID not initialized.", 400, "NO_ROOM_ID");
    }
    this.kvSet("roomId", roomId);

    const fresh = await loadRoomBundleFromSupabase(this.env, roomId);
    this.saveBundleToSql(fresh);
    return fresh;
  }

  private toClientSnapshot(bundle: RoomBundle) {
    return {
      auctionState: bundle.auctionState,
      bids: bundle.bids.slice(0, 12).map((b) => ({
        id: b.id,
        roomId: b.roomId,
        playerId: b.playerId,
        teamId: b.teamId,
        amount: b.amount,
        createdAt: b.createdAt,
        createdBy: b.createdBy,
      })),
      players: bundle.players,
      roundInterests: bundle.roundInterests,
      roomTimerSeconds: bundle.room.timerSeconds,
      serverTime: Date.now(),
      squads: bundle.squads,
      teams: bundle.teams,
    };
  }

  private async scheduleClockAlarm(bundle: RoomBundle): Promise<void> {
    const { phase, expiresAt } = bundle.auctionState;
    if (phase === "LIVE" && expiresAt) {
      const target = Math.max(Date.now() + 25, new Date(expiresAt).getTime() + CLOCK_MARGIN_MS);
      await this.ctx.storage.setAlarm(target);
    } else {
      await this.ctx.storage.deleteAlarm();
    }
  }

  private broadcast(event: unknown, exclude?: WebSocket): void {
    const frame = JSON.stringify({ t: "event", event });
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      try {
        ws.send(frame);
      } catch {
        // Closed socket will clean up on close
      }
    }
  }

  private notifyAppSync(roomCode: string): void {
    const appUrl = (this.env.APP_URL ?? "").trim().replace(/\/+$/, "");
    if (!appUrl || !this.env.LIVE_WORKER_SECRET) return;

    this.ctx.waitUntil(
      fetch(`${appUrl}/api/rooms/${roomCode}/live-sync`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.env.LIVE_WORKER_SECRET}` },
        signal: AbortSignal.timeout(2_500),
      }).catch(() => {}),
    );
  }

  private takeToken(ws: WebSocket): void {
    const now = Date.now();
    const bucket = this.tokensBySocket.get(ws) ?? { tokens: BURST, refilledAt: now };
    bucket.tokens = Math.min(BURST, bucket.tokens + ((now - bucket.refilledAt) / 1_000) * REFILL_PER_SECOND);
    bucket.refilledAt = now;
    if (bucket.tokens < 1) {
      this.tokensBySocket.set(ws, bucket);
      throw new WorkerError("Too many actions. Wait a moment.", 429, "RATE_LIMITED");
    }
    bucket.tokens -= 1;
    this.tokensBySocket.set(ws, bucket);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const roomIdHeader = request.headers.get("X-Room-Id") ?? undefined;
    if (roomIdHeader) {
      this.kvSet("roomId", roomIdHeader);
    }

    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const userId = request.headers.get("X-User-Id") ?? "";
      const isAdmin = request.headers.get("X-Is-Admin") === "1";

      const bundle = await this.withLock(async () => {
        const b = await this.ensureBundle(roomIdHeader);
        await this.scheduleClockAlarm(b);
        return b;
      });

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      server.serializeAttachment({ userId, isAdmin } satisfies SocketMeta);
      this.ctx.acceptWebSocket(server);
      server.send(
        JSON.stringify({
          t: "ready",
          snapshot: this.toClientSnapshot(bundle),
          serverTime: Date.now(),
        }),
      );
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/internal/snapshot" && request.method === "GET") {
      try {
        const bundle = await this.withLock(() => this.ensureBundle(roomIdHeader));
        return jsonResponse({ snapshot: this.toClientSnapshot(bundle) });
      } catch (error) {
        const status = error instanceof WorkerError ? error.status : 500;
        const message = error instanceof Error ? error.message : "Snapshot error";
        return jsonResponse({ error: message }, status);
      }
    }

    if (url.pathname === "/internal/sync" && request.method === "POST") {
      const forceReset = url.searchParams.get("force") === "1";
      let forgotten = false;
      await this.withLock(async () => {
        const id = roomIdHeader || this.kvGet("roomId");
        if (!id) return;
        const current = this.bundle ?? (this.kvGet("bundle") ? (JSON.parse(this.kvGet("bundle")!) as RoomBundle) : null);
        if (current?.dirty && !forceReset) {
          await flushDirtyStateToSupabase(this.env, current).catch(() => {});
        }
        // A sync for a deleted room threw "Room was not found" and kept the stale copy
        // and its timer alive. Forget the room instead.
        const fresh = await loadRoomBundleFromSupabase(this.env, id).catch((error) => error);
        if (fresh instanceof WorkerError && fresh.code === "ROOM_NOT_FOUND") {
          await this.forgetRoom();
          forgotten = true;
          return;
        }
        if (fresh instanceof Error) throw fresh;
        this.saveBundleToSql(fresh);
        await this.scheduleClockAlarm(fresh);
        this.broadcast({ type: "changed" });
      });
      return jsonResponse(forgotten ? { synced: false, roomDeleted: true } : { synced: true });
    }

    if (url.pathname === "/internal/command" && request.method === "POST") {
      try {
        const payload = (await request.json()) as {
          command: LiveCommand;
          userId: string;
          isAdmin: boolean;
          body?: unknown;
        };
        if (!LIVE_COMMANDS.has(payload.command)) {
          return jsonResponse({ error: "Invalid command.", code: "INVALID_INPUT" }, 400);
        }
        const result = await this.withLock(() =>
          this.executeCommand(
            payload.command,
            { userId: payload.userId, isAdmin: payload.isAdmin },
            payload.body,
            undefined,
            roomIdHeader,
          ),
        );
        return jsonResponse(result);
      } catch (error) {
        const status = error instanceof WorkerError ? error.status : 500;
        const code = error instanceof WorkerError ? error.code : "WORKER_ERROR";
        const message = error instanceof Error ? error.message : "Command failed.";
        return jsonResponse({ error: message, code }, status);
      }
    }

    return jsonResponse({ error: "Not found." }, 404);
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
    let message: { t?: unknown; seq?: unknown; body?: unknown };
    try {
      message = JSON.parse(text) ?? {};
    } catch {
      return;
    }

    if (message.t === "ping") {
      ws.send(JSON.stringify({ t: "pong", serverTime: Date.now() }));
      return;
    }

    if (typeof message.seq !== "number" || !LIVE_COMMANDS.has(message.t as LiveCommand)) {
      return;
    }

    const command = message.t as LiveCommand;
    const seq = message.seq;
    const meta = (ws.deserializeAttachment() as SocketMeta | null) ?? { userId: "", isAdmin: false };
    const startedAt = performance.now();

    const reply = (status: number, body: unknown) => {
      try {
        ws.send(
          JSON.stringify({
            t: "ack",
            seq,
            status,
            body,
            serverMs: Math.round(performance.now() - startedAt),
          }),
        );
      } catch {
        // Socket closed while running
      }
    };

    try {
      this.takeToken(ws);
      const body = await this.withLock(() =>
        this.executeCommand(command, meta, message.body, ws),
      );
      reply(200, body);
    } catch (error) {
      const status = error instanceof WorkerError ? error.status : 500;
      const code = error instanceof WorkerError ? error.code : "WORKER_ERROR";
      const errMsg = error instanceof Error ? error.message : "Something went wrong.";
      reply(status, { error: errMsg, code });
    }
  }

  webSocketClose(): void {
    // WebSocket Hibernation manages active handles automatically
  }

  webSocketError(ws: WebSocket): void {
    try {
      ws.close(1011, "Socket error");
    } catch {
      // ignore
    }
  }

  async alarm(): Promise<void> {
    await this.withLock(async () => {
      const bundle = await this.ensureBundle().catch(() => null);
      if (!bundle) return;
      const { phase, currentPlayerId, version, expiresAt } = bundle.auctionState;
      if (phase !== "LIVE" || !currentPlayerId || !expiresAt) return;
      if (new Date(expiresAt).getTime() - 2_000 > Date.now()) {
        await this.scheduleClockAlarm(bundle);
        return;
      }

      try {
        await this.executeCommand(
          "advance",
          { userId: "clock", isAdmin: false },
          { expectedPlayerId: currentPlayerId, expectedVersion: version, auto: true },
        );
      } catch (error) {
        console.warn("[do] alarm advance error:", error instanceof Error ? error.message : error);
        // Retrying the same stale copy failed forever (a deleted room looped every 2.5 s,
        // calling Supabase each time). Reload the room: gone -> forget it; else retry on fresh state.
        const fresh = await loadRoomBundleFromSupabase(this.env, bundle.room.id).catch((loadError) => loadError);
        if (fresh instanceof WorkerError && fresh.code === "ROOM_NOT_FOUND") {
          await this.forgetRoom();
          return;
        }
        if (fresh instanceof Error) {
          await this.ctx.storage.setAlarm(Date.now() + 2_500);
          return;
        }
        this.saveBundleToSql(fresh);
        await this.scheduleClockAlarm(fresh);
      }
    });
  }

  private async executeCommand(
    command: LiveCommand,
    actor: SocketMeta,
    rawBody: unknown,
    sourceWs?: WebSocket,
    roomIdHint?: string,
  ): Promise<Record<string, unknown>> {
    const bundle = await this.ensureBundle(roomIdHint);
    const { room, auctionState, teams, players, squads } = bundle;

    switch (command) {
      case "bid": {
        const body = (rawBody ?? {}) as {
          teamId?: string;
          increment?: number;
          expectedPlayerId?: string;
          expectedAmount?: number;
        };
        if (!body.teamId) {
          throw new WorkerError("Team ID is required.", 400, "INVALID_INPUT");
        }
        const team = teams.find((t) => t.id === body.teamId);
        if (!team) {
          throw new WorkerError("Team was not found.", 404, "TEAM_NOT_FOUND");
        }
        if (team.ownerUserId && !actor.isAdmin && team.ownerUserId !== actor.userId) {
          throw new WorkerError(
            "You can only bid for your own team unless you are an admin.",
            403,
            "TEAM_ACCESS_DENIED",
          );
        }
        const currentPlayer = players.find((p) => p.id === auctionState.currentPlayerId) ?? null;
        if (!currentPlayer) {
          throw new WorkerError("No active player is available for bidding.", 400, "NO_ACTIVE_PLAYER");
        }
        if (body.expectedPlayerId && auctionState.currentPlayerId !== body.expectedPlayerId) {
          throw new WorkerError(
            "That player is closed. Check the new player and bid again.",
            409,
            "PLAYER_CHANGED",
          );
        }

        // Price first, step second: a race loser at the 1 Cr line otherwise read
        // "Invalid bid increment" (their step became too small) instead of the real reason.
        if (
          body.expectedAmount !== undefined &&
          body.increment !== undefined &&
          auctionState.currentBid !== null &&
          auctionState.currentBid + body.increment !== body.expectedAmount
        ) {
          throw new WorkerError("The price changed. Check the new price and bid again.", 409, "PRICE_CHANGED");
        }

        const squadCount = squads.filter((s) => s.teamId === team.id).length;
        const now = new Date();
        const { nextExpiresAt } = validateBidPlacement({
          room,
          auctionState,
          team,
          teamSquadCount: squadCount,
          now,
          increment: body.increment,
        });

        const nextAmount = getNextBidAmount(currentPlayer, auctionState, body.increment);
        if (body.expectedAmount !== undefined && nextAmount !== body.expectedAmount) {
          throw new WorkerError(
            "The price changed. Check the new price and bid again.",
            409,
            "PRICE_CHANGED",
          );
        }
        if (team.purseRemaining < nextAmount) {
          throw new WorkerError("Team does not have enough purse for this bid.", 400, "LOW_PURSE");
        }

        const nextVersion = auctionState.version + 1;
        bundle.auctionState = {
          ...auctionState,
          currentBid: nextAmount,
          currentTeamId: team.id,
          expiresAt: nextExpiresAt,
          version: nextVersion,
          lastEvent: "NEW_BID",
        };
        bundle.bids = [
          {
            id: crypto.randomUUID(),
            roomId: room.id,
            playerId: currentPlayer.id,
            teamId: team.id,
            amount: nextAmount,
            createdAt: now.toISOString(),
            createdBy: actor.userId,
            persisted: false,
          },
          // Unsaved bids must all stay until the flush writes them to Supabase; a cap here
          // dropped the oldest bids of a long war (15 bids stored 12). Saved ones trim to 11.
          ...bundle.bids.filter((b, i) => !b.persisted || i < 11),
        ];
        bundle.dirty = true;
        this.saveBundleToSql(bundle);
        await this.scheduleClockAlarm(bundle);

        this.broadcast(
          {
            type: "bid",
            bid: {
              playerId: currentPlayer.id,
              teamId: team.id,
              amount: nextAmount,
              expiresAt: nextExpiresAt,
              timerSeconds: room.timerSeconds,
              version: nextVersion,
            },
          },
          sourceWs,
        );

        return {
          amount: nextAmount,
          expiresAt: nextExpiresAt,
          timerSeconds: room.timerSeconds,
          version: nextVersion,
        };
      }

      case "skip": {
        const body = (rawBody ?? {}) as { teamId?: string };
        if (!body.teamId) {
          throw new WorkerError("Team ID is required.", 400, "INVALID_INPUT");
        }
        const team = teams.find((t) => t.id === body.teamId);
        if (!team) {
          throw new WorkerError("Team was not found.", 404, "TEAM_NOT_FOUND");
        }
        if (!actor.isAdmin && team.ownerUserId !== actor.userId) {
          throw new WorkerError("You can only vote to skip for your own team.", 403, "TEAM_ACCESS_DENIED");
        }
        if (auctionState.phase !== "LIVE") {
          throw new WorkerError("Auction is not live.", 400, "INVALID_PHASE");
        }
        if (!auctionState.currentPlayerId) {
          throw new WorkerError("No active player to skip.", 400, "NO_ACTIVE_PLAYER");
        }
        if (auctionState.skipVoteTeamIds.includes(body.teamId)) {
          return { voted: true, alreadyVoted: true };
        }

        const nextSkipVotes = [...auctionState.skipVoteTeamIds, body.teamId];
        const allVoted = actor.isAdmin || nextSkipVotes.length >= teams.length;
        const nextExpiresAt = allVoted ? new Date().toISOString() : auctionState.expiresAt;
        const nextVersion = auctionState.version + 1;

        bundle.auctionState = {
          ...auctionState,
          skipVoteTeamIds: nextSkipVotes,
          expiresAt: nextExpiresAt,
          version: nextVersion,
          lastEvent: allVoted ? "ALL_SKIPPED" : "SKIP_VOTED",
        };
        bundle.dirty = true;
        this.saveBundleToSql(bundle);
        await this.scheduleClockAlarm(bundle);

        this.broadcast({ type: "state", state: bundle.auctionState }, sourceWs);

        return {
          expiresAt: nextExpiresAt,
          voted: true,
          voteCount: nextSkipVotes.length,
          total: teams.length,
          allVoted,
          version: nextVersion,
        };
      }

      case "advance": {
        const body = (rawBody ?? {}) as {
          expectedPlayerId?: string;
          expectedVersion?: number;
          auto?: boolean;
        };
        const alreadyAdvanced =
          (body.expectedPlayerId && auctionState.currentPlayerId !== body.expectedPlayerId) ||
          (body.expectedVersion !== undefined && auctionState.version !== body.expectedVersion);

        if (alreadyAdvanced || auctionState.phase !== "LIVE") {
          return {
            noop: true,
            phase: auctionState.phase,
            round: auctionState.currentRound,
            playerId: auctionState.currentPlayerId,
            version: auctionState.version,
          };
        }

        const resolution = resolveExpiredAuction({
          room,
          auctionState,
          players,
          now: new Date(),
          forceResolution: actor.isAdmin && !body.auto,
        });

        const nextVersion = await commitResolutionToSupabase(this.env, bundle, resolution);
        const winningTeamId = resolution.sold ? auctionState.currentTeamId : null;
        const winningBid = resolution.sold ? auctionState.currentBid : null;

        if (resolution.sold && winningTeamId && winningBid !== null) {
          bundle.players = bundle.players.map((p) =>
            p.id === resolution.currentPlayer.id
              ? { ...p, status: "SOLD", currentTeamId: winningTeamId, soldPrice: winningBid }
              : p,
          );
          bundle.teams = bundle.teams.map((t) =>
            t.id === winningTeamId ? { ...t, purseRemaining: t.purseRemaining - winningBid } : t,
          );
          bundle.squads = [
            {
              id: crypto.randomUUID(),
              roomId: room.id,
              teamId: winningTeamId,
              playerId: resolution.currentPlayer.id,
              purchasePrice: winningBid,
              acquiredInRound: auctionState.currentRound,
              createdAt: new Date().toISOString(),
            },
            ...bundle.squads,
          ];
        } else {
          bundle.players = bundle.players.map((p) =>
            p.id === resolution.currentPlayer.id
              ? { ...p, status: "UNSOLD", currentTeamId: null, soldPrice: null }
              : p,
          );
        }

        bundle.auctionState = {
          roomId: room.id,
          phase: resolution.nextPhase,
          currentRound: resolution.nextRound,
          currentPlayerId: resolution.nextPlayerId,
          currentBid: null,
          currentTeamId: null,
          expiresAt: resolution.expiresAt,
          pausedRemainingMs: null,
          skipVoteTeamIds: [],
          version: nextVersion,
          lastEvent: resolution.lastEvent,
        };
        bundle.dirty = false;
        this.saveBundleToSql(bundle);
        await this.scheduleClockAlarm(bundle);

        const sale = {
          expiresAt: resolution.expiresAt,
          phase: resolution.nextPhase,
          previousPlayerId: resolution.currentPlayer.id,
          previousPlayerStatus: resolution.sold ? "SOLD" : "UNSOLD",
          round: resolution.nextRound,
          playerId: resolution.nextPlayerId,
          version: nextVersion,
          winningBid,
          winningTeamId,
        };

        this.broadcast({ type: "sale", sale }, sourceWs);
        this.notifyAppSync(room.code);
        return sale;
      }

      case "pause": {
        if (!actor.isAdmin) {
          throw new WorkerError("Only room admins can perform this action.", 403, "ADMIN_REQUIRED");
        }
        const prevState = bundle.auctionState;
        const prevDirty = bundle.dirty;
        const nextPaused = buildPausedAuctionState(auctionState, new Date());
        bundle.auctionState = {
          ...nextPaused,
          version: auctionState.version + 1,
        };
        bundle.dirty = true;
        try {
          await flushDirtyStateToSupabase(this.env, bundle);
        } catch (error) {
          bundle.auctionState = prevState;
          bundle.dirty = prevDirty;
          throw error;
        }
        this.saveBundleToSql(bundle);
        await this.scheduleClockAlarm(bundle);

        this.broadcast({ type: "state", state: bundle.auctionState }, sourceWs);
        this.notifyAppSync(room.code);

        return {
          paused: true,
          expiresAt: bundle.auctionState.expiresAt,
          lastEvent: bundle.auctionState.lastEvent,
          pausedRemainingMs: bundle.auctionState.pausedRemainingMs,
          phase: bundle.auctionState.phase,
          version: bundle.auctionState.version,
        };
      }

      case "resume": {
        if (!actor.isAdmin) {
          throw new WorkerError("Only room admins can perform this action.", 403, "ADMIN_REQUIRED");
        }
        const prevState = bundle.auctionState;
        const prevDirty = bundle.dirty;
        const nextResumed = buildResumedAuctionState(room, auctionState, new Date());
        bundle.auctionState = {
          ...nextResumed,
          version: auctionState.version + 1,
        };
        bundle.dirty = true;
        try {
          await flushDirtyStateToSupabase(this.env, bundle);
        } catch (error) {
          bundle.auctionState = prevState;
          bundle.dirty = prevDirty;
          throw error;
        }
        this.saveBundleToSql(bundle);
        await this.scheduleClockAlarm(bundle);

        this.broadcast({ type: "state", state: bundle.auctionState }, sourceWs);
        this.notifyAppSync(room.code);

        return {
          resumed: true,
          expiresAt: bundle.auctionState.expiresAt,
          lastEvent: bundle.auctionState.lastEvent,
          pausedRemainingMs: bundle.auctionState.pausedRemainingMs,
          phase: bundle.auctionState.phase,
          version: bundle.auctionState.version,
        };
      }

      case "endRound": {
        if (!actor.isAdmin) {
          throw new WorkerError("Only room admins can perform this action.", 403, "ADMIN_REQUIRED");
        }
        if (auctionState.phase === "COMPLETED") {
          return { ok: true, phase: auctionState.phase, version: auctionState.version };
        }
        await commitEndRoundToSupabase(this.env, bundle, MAX_AUCTION_ROUNDS);
        const fresh = await loadRoomBundleFromSupabase(this.env, room.id);
        this.saveBundleToSql(fresh);
        await this.scheduleClockAlarm(fresh);

        this.broadcast({ type: "state", state: fresh.auctionState, resync: true }, sourceWs);
        this.notifyAppSync(room.code);
        return { ok: true, phase: fresh.auctionState.phase, version: fresh.auctionState.version };
      }

      case "nextRound": {
        if (!actor.isAdmin) {
          throw new WorkerError("Only room admins can perform this action.", 403, "ADMIN_REQUIRED");
        }
        if (auctionState.phase !== "ROUND_END") {
          throw new WorkerError("Auction is not at round end.", 400, "INVALID_PHASE");
        }
        const body = (rawBody ?? {}) as { playerIds?: string[] };
        const playerIds = Array.isArray(body.playerIds) ? body.playerIds : [];

        // Reload fresh round_interests before resolving next round ballot
        const refreshed = await loadRoomBundleFromSupabase(this.env, room.id);
        refreshed.auctionState = bundle.auctionState;
        refreshed.dirty = bundle.dirty;
        const { selectedPlayerIds, expiresAt, nextRound } = await commitStartNextRoundToSupabase(
          this.env,
          refreshed,
          playerIds,
        );
        const fresh = await loadRoomBundleFromSupabase(this.env, room.id);
        this.saveBundleToSql(fresh);
        await this.scheduleClockAlarm(fresh);

        this.broadcast({ type: "state", state: fresh.auctionState, resync: true }, sourceWs);
        this.notifyAppSync(room.code);
        return {
          round: nextRound,
          expiresAt,
          playerId: selectedPlayerIds[0],
          selectedPlayerIds,
          version: fresh.auctionState.version,
        };
      }
    }
  }
}
