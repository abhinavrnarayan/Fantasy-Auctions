import {
  type AuctionPhase,
  type AuctionState,
  type Bid,
  type Player,
  type Room,
  type RoomBundle,
  type RoundInterest,
  type SquadEntry,
  type Team,
  WorkerError,
} from "./auction-logic";

export interface SupabaseEnv {
  SUPABASE_URL: string;
  SUPABASE_SECRET_KEY: string;
}

const LIVE_STAT_KEYS = ["franchise", "team", "ipl_team"] as const;

function slimStats(stats: Record<string, unknown> | null) {
  if (!stats) return null;
  const slim: Record<string, unknown> = {};
  for (const key of LIVE_STAT_KEYS) {
    if (stats[key] !== undefined) slim[key] = stats[key];
  }
  return slim;
}

async function sbFetch<T>(
  env: SupabaseEnv,
  path: string,
  init: RequestInit = {},
  timeoutMs = 8_000,
): Promise<{ data: T; status: number }> {
  const base = env.SUPABASE_URL.replace(/\/+$/, "");
  const headers = new Headers(init.headers);
  headers.set("apikey", env.SUPABASE_SECRET_KEY);
  if (!env.SUPABASE_SECRET_KEY.startsWith("sb_secret_")) {
    headers.set("Authorization", `Bearer ${env.SUPABASE_SECRET_KEY}`);
  }
  if (!headers.has("Content-Type") && init.body) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(`${base}/rest/v1/${path}`, {
    ...init,
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!response.ok) {
    const errObj = parsed as { message?: string; code?: string; hint?: string } | null;
    const message = errObj?.message || (typeof parsed === "string" ? parsed : response.statusText);
    const err = new WorkerError(message, response.status, errObj?.code || "SUPABASE_ERROR");
    err.fromDatabase = true;
    throw err;
  }

  return { data: parsed as T, status: response.status };
}

function isMissingRpcError(err: unknown): boolean {
  if (!(err instanceof WorkerError)) return false;
  const m = err.message.toLowerCase();
  return err.code === "PGRST202" || m.includes("could not find the function") || m.includes("does not exist");
}

function mapRoom(row: Record<string, unknown>): Room {
  return {
    id: String(row.id),
    code: String(row.code),
    name: String(row.name),
    purse: Number(row.purse),
    squadSize: Number(row.squad_size),
    timerSeconds: Number(row.timer_seconds),
    bidIncrement: Number(row.bid_increment),
    ownerId: String(row.owner_id),
    createdAt: String(row.created_at),
  };
}

function mapTeam(row: Record<string, unknown>): Team {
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

function mapPlayer(row: Record<string, unknown>): Player {
  return {
    id: String(row.id),
    roomId: String(row.room_id),
    name: String(row.name),
    role: String(row.role),
    nationality: (row.nationality as string | null | undefined) ?? null,
    basePrice: Number(row.base_price),
    status: row.status as Player["status"],
    stats: slimStats((row.stats as Record<string, unknown> | null | undefined) ?? null),
    orderIndex: Number(row.order_index),
    currentTeamId: (row.current_team_id as string | null | undefined) ?? null,
    soldPrice: (row.sold_price as number | null | undefined) ?? null,
    statusChangedAt: (row.status_changed_at as string | null | undefined) ?? null,
  };
}

function mapAuctionState(row: Record<string, unknown>): AuctionState {
  return {
    roomId: String(row.room_id),
    phase: row.phase as AuctionPhase,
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

function mapSquadEntry(row: Record<string, unknown>): SquadEntry {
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

export async function loadRoomBundleFromSupabase(
  env: SupabaseEnv,
  roomId: string,
): Promise<RoomBundle> {
  const [roomsRes, stateRes, teamsRes, playersRes, squadsRes, bidsRes, interestsRes] =
    await Promise.all([
      sbFetch<Array<Record<string, unknown>>>(env, `rooms?id=eq.${roomId}&select=*`),
      sbFetch<Array<Record<string, unknown>>>(env, `auction_state?room_id=eq.${roomId}&select=*`),
      sbFetch<Array<Record<string, unknown>>>(
        env,
        `teams?room_id=eq.${roomId}&order=created_at.asc&select=*`,
      ),
      sbFetch<Array<Record<string, unknown>>>(
        env,
        `players?room_id=eq.${roomId}&order=order_index.asc&select=*`,
      ),
      sbFetch<Array<Record<string, unknown>>>(env, `squad?room_id=eq.${roomId}&select=*`),
      sbFetch<Array<Record<string, unknown>>>(
        env,
        `bids?room_id=eq.${roomId}&order=created_at.desc&limit=12&select=*`,
      ),
      sbFetch<Array<Record<string, unknown>>>(
        env,
        `round_interests?room_id=eq.${roomId}&select=round,team_id,player_id`,
      ),
    ]);

  const roomRow = roomsRes.data?.[0];
  if (!roomRow) {
    throw new WorkerError("Room was not found.", 404, "ROOM_NOT_FOUND");
  }
  const stateRow = stateRes.data?.[0];
  if (!stateRow) {
    throw new WorkerError("Auction has not started yet.", 400, "NO_AUCTION_STATE");
  }

  return {
    room: mapRoom(roomRow),
    auctionState: mapAuctionState(stateRow),
    teams: (teamsRes.data ?? []).map(mapTeam),
    players: (playersRes.data ?? []).map(mapPlayer),
    squads: (squadsRes.data ?? []).map(mapSquadEntry),
    bids: (bidsRes.data ?? []).map((row) => ({
      id: String(row.id),
      roomId: String(row.room_id),
      playerId: String(row.player_id),
      teamId: String(row.team_id),
      amount: Number(row.amount),
      createdAt: String(row.created_at),
      createdBy: String(row.created_by),
      persisted: true,
    })),
    roundInterests: (interestsRes.data ?? []).map((row) => ({
      round: Number(row.round),
      teamId: String(row.team_id),
      playerId: String(row.player_id),
    })),
    dirty: false,
  };
}

export async function flushDirtyStateToSupabase(
  env: SupabaseEnv,
  bundle: RoomBundle,
): Promise<void> {
  if (!bundle.dirty) return;

  const { auctionState, bids, room } = bundle;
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

  const statePromise = sbFetch<unknown>(
    env,
    `auction_state?room_id=eq.${room.id}`,
    {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        phase: auctionState.phase,
        current_bid: auctionState.currentBid,
        current_team_id: auctionState.currentTeamId,
        expires_at: auctionState.expiresAt,
        paused_remaining_ms: auctionState.pausedRemainingMs,
        skip_vote_team_ids: auctionState.skipVoteTeamIds,
        version: auctionState.version,
        last_event: auctionState.lastEvent,
      }),
    },
  );

  const bidsPromise =
    unpersistedBids.length > 0
      ? sbFetch<unknown>(env, "bids?on_conflict=id", {
          method: "POST",
          headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
          body: JSON.stringify(unpersistedBids),
        }).catch(() => {})
      : Promise.resolve();

  await Promise.all([statePromise, bidsPromise]);
  bundle.dirty = false;
  bundle.bids = bundle.bids.map((b) => ({ ...b, persisted: true }));
}

export async function commitResolutionToSupabase(
  env: SupabaseEnv,
  bundle: RoomBundle,
  resolution: {
    sold: boolean;
    currentPlayer: Player;
    nextRound: number;
    nextPlayerId: string | null;
    nextPhase: AuctionPhase;
    expiresAt: string | null;
    lastEvent: string;
  },
): Promise<number> {
  const { room, auctionState, teams } = bundle;
  await flushDirtyStateToSupabase(env, bundle);

  try {
    let expectedVersion = auctionState.version;
    let rpcRes = await sbFetch<Array<{ version: number }>>(
      env,
      "rpc/resolve_auction_player",
      {
        method: "POST",
        body: JSON.stringify({
          p_room_id: room.id,
          p_expected_version: expectedVersion,
          p_next_phase: resolution.nextPhase,
          p_next_player_id: resolution.nextPlayerId,
          p_next_round: resolution.nextRound,
          p_expires_at: resolution.expiresAt,
          p_last_event: resolution.lastEvent,
        }),
      },
    );
    let row = rpcRes.data?.[0];
    if (!row) {
      // Retry only when Postgres is BEHIND this Durable Object on the SAME player (a
      // non-dirty bundle skipped flushing). A newer version means someone else already
      // wrote, e.g. this very sale succeeded and only its reply was lost: writing our
      // bid then would sell the next player to the previous winner (test DB-26).
      const curRes = await sbFetch<Array<{ version: number; current_player_id: string | null }>>(
        env,
        `auction_state?room_id=eq.${room.id}&select=version,current_player_id`,
      );
      const dbVersion = Number(curRes.data?.[0]?.version ?? 0);
      if (
        dbVersion > 0 &&
        dbVersion < auctionState.version &&
        curRes.data?.[0]?.current_player_id === auctionState.currentPlayerId
      ) {
        expectedVersion = auctionState.version;
        bundle.dirty = true;
        bundle.auctionState = { ...auctionState, version: expectedVersion };
        await flushDirtyStateToSupabase(env, bundle);
        rpcRes = await sbFetch<Array<{ version: number }>>(
          env,
          "rpc/resolve_auction_player",
          {
            method: "POST",
            body: JSON.stringify({
              p_room_id: room.id,
              p_expected_version: expectedVersion,
              p_next_phase: resolution.nextPhase,
              p_next_player_id: resolution.nextPlayerId,
              p_next_round: resolution.nextRound,
              p_expires_at: resolution.expiresAt,
              p_last_event: resolution.lastEvent,
            }),
          },
        );
        row = rpcRes.data?.[0];
      }
    }
    if (!row) {
      throw new WorkerError("Auction state changed. Refresh and retry.", 409, "VERSION_CONFLICT");
    }
    return Number(row.version);
  } catch (err) {
    if (!isMissingRpcError(err)) throw err;
  }

  // Fallback if migration 015 RPC is unavailable
  if (resolution.sold) {
    const winningTeam = teams.find((t) => t.id === auctionState.currentTeamId);
    if (!winningTeam || !auctionState.currentBid) {
      throw new WorkerError("Winning bid data is missing.", 500, "INVALID_SALE");
    }
    await sbFetch(env, `players?id=eq.${resolution.currentPlayer.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        status: "SOLD",
        current_team_id: winningTeam.id,
        sold_price: auctionState.currentBid,
      }),
    });
    await sbFetch(env, `teams?id=eq.${winningTeam.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        purse_remaining: winningTeam.purseRemaining - auctionState.currentBid,
      }),
    });
    await sbFetch(env, "squad", {
      method: "POST",
      body: JSON.stringify({
        room_id: room.id,
        team_id: winningTeam.id,
        player_id: resolution.currentPlayer.id,
        purchase_price: auctionState.currentBid,
        acquired_in_round: auctionState.currentRound,
      }),
    });
  } else {
    await sbFetch(env, `players?id=eq.${resolution.currentPlayer.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        status: "UNSOLD",
        current_team_id: null,
        sold_price: null,
      }),
    });
  }

  const nextVersion = auctionState.version + 1;
  await sbFetch(env, `auction_state?room_id=eq.${room.id}`, {
    method: "PATCH",
    body: JSON.stringify({
      phase: resolution.nextPhase,
      current_round: resolution.nextRound,
      current_player_id: resolution.nextPlayerId,
      current_bid: null,
      current_team_id: null,
      expires_at: resolution.expiresAt,
      paused_remaining_ms: null,
      skip_vote_team_ids: [],
      version: nextVersion,
      last_event: resolution.lastEvent,
    }),
  });
  return nextVersion;
}

export async function commitEndRoundToSupabase(
  env: SupabaseEnv,
  bundle: RoomBundle,
  maxRounds: number,
): Promise<Record<string, unknown>> {
  await flushDirtyStateToSupabase(env, bundle);
  const { room, auctionState } = bundle;

  // Completing the auction from ROUND_END must directly mark COMPLETED (the
  // SQL end_auction_round RPC loops back to ROUND_END whenever unsold players exist).
  if (auctionState.phase === "ROUND_END") {
    await sbFetch(env, `players?room_id=eq.${room.id}&status=eq.AVAILABLE`, {
      method: "PATCH",
      body: JSON.stringify({ status: "UNSOLD", current_team_id: null, sold_price: null }),
    }).catch(() => {});

    const curRes = await sbFetch<Array<{ version: number }>>(
      env,
      `auction_state?room_id=eq.${room.id}&select=version`,
    );
    const dbVersion = Number(curRes.data?.[0]?.version ?? auctionState.version);
    const nextVersion = Math.max(auctionState.version, dbVersion) + 1;
    const nextRows = await sbFetch<Array<Record<string, unknown>>>(
      env,
      `auction_state?room_id=eq.${room.id}`,
      {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          phase: "COMPLETED",
          current_player_id: null,
          current_bid: null,
          current_team_id: null,
          expires_at: null,
          paused_remaining_ms: null,
          skip_vote_team_ids: [],
          version: nextVersion,
          last_event: "AUCTION_COMPLETED",
        }),
      },
    );
    return nextRows.data?.[0] ?? { phase: "COMPLETED", version: nextVersion };
  }

  try {
    let expectedVersion = auctionState.version;
    let res = await sbFetch<Array<Record<string, unknown>>>(env, "rpc/end_auction_round", {
      method: "POST",
      body: JSON.stringify({
        p_room_id: room.id,
        p_expected_version: expectedVersion,
        p_max_rounds: maxRounds,
      }),
    });
    let row = res.data?.[0];
    if (!row) {
      // The Durable Object is the room's single serialized writer; if Postgres version drifted,
      // sync the DB version once and retry end_auction_round cleanly.
      const curRes = await sbFetch<Array<{ version: number }>>(
        env,
        `auction_state?room_id=eq.${room.id}&select=version`,
      );
      const dbVersion = Number(curRes.data?.[0]?.version ?? 0);
      if (dbVersion > 0 && dbVersion !== expectedVersion) {
        expectedVersion = dbVersion;
        res = await sbFetch<Array<Record<string, unknown>>>(env, "rpc/end_auction_round", {
          method: "POST",
          body: JSON.stringify({
            p_room_id: room.id,
            p_expected_version: expectedVersion,
            p_max_rounds: maxRounds,
          }),
        });
        row = res.data?.[0];
      }
    }
    if (!row) {
      throw new WorkerError("Auction state changed. Refresh and retry.", 409, "VERSION_CONFLICT");
    }
    return row;
  } catch (err) {
    if (!isMissingRpcError(err)) throw err;
  }

  await sbFetch(env, `players?room_id=eq.${room.id}&status=eq.AVAILABLE`, {
    method: "PATCH",
    body: JSON.stringify({ status: "UNSOLD", current_team_id: null, sold_price: null }),
  });
  const unsoldRes = await sbFetch<Array<{ id: string }>>(
    env,
    `players?room_id=eq.${room.id}&status=eq.UNSOLD&select=id`,
  );
  const hasUnsold = (unsoldRes.data ?? []).length > 0;
  const goToRoundEnd = hasUnsold && auctionState.currentRound < maxRounds;
  const nextPhase = goToRoundEnd ? "ROUND_END" : "COMPLETED";
  const nextVersion = auctionState.version + 1;
  const nextRows = await sbFetch<Array<Record<string, unknown>>>(
    env,
    `auction_state?room_id=eq.${room.id}`,
    {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        phase: nextPhase,
        current_player_id: null,
        current_bid: null,
        current_team_id: null,
        expires_at: null,
        paused_remaining_ms: null,
        skip_vote_team_ids: [],
        version: nextVersion,
        last_event: goToRoundEnd ? "ROUND_END" : "AUCTION_COMPLETED",
      }),
    },
  );
  return nextRows.data?.[0] ?? {};
}

export async function commitStartNextRoundToSupabase(
  env: SupabaseEnv,
  bundle: RoomBundle,
  playerIds: string[],
): Promise<{ row: Record<string, unknown>; selectedPlayerIds: string[]; expiresAt: string; nextRound: number }> {
  await flushDirtyStateToSupabase(env, bundle);
  const { room, auctionState, teams, players, roundInterests } = bundle;
  const nextRound = auctionState.currentRound + 1;

  const ownedTeamIds = teams.filter((t) => t.ownerUserId).map((t) => t.id);
  let eligibleIds = Array.from(new Set(playerIds));
  if (ownedTeamIds.length > 0) {
    const ownedSet = new Set(ownedTeamIds);
    eligibleIds = Array.from(
      new Set(
        roundInterests
          .filter((ri) => ri.round === nextRound && ownedSet.has(ri.teamId))
          .map((ri) => ri.playerId),
      ),
    );
  }
  if (eligibleIds.length === 0) {
    throw new WorkerError(
      ownedTeamIds.length > 0
        ? "No team owner selections have been submitted for the next round yet."
        : "Select at least one player for the next round.",
      400,
      "NO_PLAYERS",
    );
  }

  const eligibleSet = new Set(eligibleIds);
  const candidates = players.filter((p) => p.status === "UNSOLD" && eligibleSet.has(p.id));
  if (candidates.length === 0) {
    throw new WorkerError("No unsold players found for next round.", 400, "NO_PLAYERS");
  }

  // Fisher-Yates shuffle
  const shuffled = [...candidates];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const selectedPlayerIds = shuffled.map((p) => p.id);
  const expiresAt = new Date(Date.now() + room.timerSeconds * 1000).toISOString();

  let expectedVersion = auctionState.version;
  let res = await sbFetch<Array<Record<string, unknown>>>(env, "rpc/start_next_round", {
    method: "POST",
    body: JSON.stringify({
      p_room_id: room.id,
      p_expected_version: expectedVersion,
      p_player_ids: selectedPlayerIds,
      p_expires_at: expiresAt,
    }),
  });
  let row = res.data?.[0];
  if (!row) {
    const curRes = await sbFetch<Array<{ version: number }>>(
      env,
      `auction_state?room_id=eq.${room.id}&select=version`,
    );
    const dbVersion = Number(curRes.data?.[0]?.version ?? 0);
    if (dbVersion > 0 && dbVersion !== expectedVersion) {
      expectedVersion = dbVersion;
      res = await sbFetch<Array<Record<string, unknown>>>(env, "rpc/start_next_round", {
        method: "POST",
        body: JSON.stringify({
          p_room_id: room.id,
          p_expected_version: expectedVersion,
          p_player_ids: selectedPlayerIds,
          p_expires_at: expiresAt,
        }),
      });
      row = res.data?.[0];
    }
  }
  if (!row) {
    throw new WorkerError("Auction state changed. Refresh and retry.", 409, "VERSION_CONFLICT");
  }
  return { row, selectedPlayerIds, expiresAt, nextRound };
}
