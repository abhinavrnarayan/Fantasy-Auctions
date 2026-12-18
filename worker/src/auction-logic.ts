export type AuctionPhase = "WAITING" | "LIVE" | "PAUSED" | "ROUND_END" | "COMPLETED";

export interface Room {
  id: string;
  code: string;
  name: string;
  purse: number;
  squadSize: number;
  timerSeconds: number;
  bidIncrement: number;
  ownerId: string;
  createdAt: string;
}

export interface Team {
  id: string;
  roomId: string;
  name: string;
  shortCode: string;
  purseRemaining: number;
  squadLimit: number;
  ownerUserId: string | null;
  createdAt: string;
}

export interface Player {
  id: string;
  roomId: string;
  name: string;
  role: string;
  nationality: string | null;
  basePrice: number;
  status: "AVAILABLE" | "SOLD" | "UNSOLD";
  stats: Record<string, unknown> | null;
  orderIndex: number;
  currentTeamId: string | null;
  soldPrice: number | null;
  /** When the status last changed; the app's auction feed shows "Unsold" with it. */
  statusChangedAt?: string | null;
}

export interface AuctionState {
  roomId: string;
  phase: AuctionPhase;
  currentRound: number;
  currentPlayerId: string | null;
  currentBid: number | null;
  currentTeamId: string | null;
  expiresAt: string | null;
  pausedRemainingMs: number | null;
  skipVoteTeamIds: string[];
  version: number;
  lastEvent: string | null;
}

export interface SquadEntry {
  id: string;
  roomId: string;
  teamId: string;
  playerId: string;
  purchasePrice: number;
  acquiredInRound: number;
  isRetained?: boolean;
  createdAt: string;
}

export interface Bid {
  id: string;
  roomId: string;
  playerId: string;
  teamId: string;
  amount: number;
  createdAt: string;
  createdBy: string;
  persisted?: boolean;
}

export interface RoundInterest {
  round: number;
  teamId: string;
  playerId: string;
}

export interface RoomBundle {
  room: Room;
  auctionState: AuctionState;
  teams: Team[];
  players: Player[];
  squads: SquadEntry[];
  bids: Bid[];
  roundInterests: RoundInterest[];
  dirty: boolean;
}

export class WorkerError extends Error {
  status: number;
  code: string;
  /** The message is Supabase's own text: never show it to a user. */
  fromDatabase = false;

  constructor(message: string, status = 400, code = "WORKER_ERROR") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * What a browser may see of an error. The worker's own messages for a refused action
 * (4xx) are written for users. Database text and server errors can hold internal
 * details: they become a plain message with a reference, and the Workers log keeps
 * the text under the same reference.
 */
export function clientError(error: unknown): { status: number; body: { error: string; code: string; ref?: string } } {
  if (error instanceof WorkerError && !error.fromDatabase && error.status < 500) {
    return { status: error.status, body: { error: error.message, code: error.code } };
  }
  const ref = crypto.randomUUID().slice(0, 8);
  const status = error instanceof WorkerError ? error.status : 500;
  const code = error instanceof WorkerError && !error.fromDatabase ? error.code : "WORKER_ERROR";
  console.error(`[error ${ref}] ${error instanceof WorkerError ? error.code : "UNEXPECTED"} (${status}): ${error instanceof Error ? error.message : String(error)}`);
  return {
    status,
    body: { error: `The live auction server could not do this. Try again. (Reference: ${ref})`, code, ref },
  };
}

export const BID_INCREMENTS = [1_000_000, 2_500_000, 5_000_000, 10_000_000] as const;
export const MAX_AUCTION_ROUNDS = 3;

const HIGH_INCREMENTS = [2_500_000, 5_000_000, 10_000_000];
const LOW_INCREMENTS = [1_000_000, 2_500_000, 5_000_000, 10_000_000];

export function getAllowedIncrements(currentBid: number | null): number[] {
  if (currentBid === null) return [];
  return currentBid >= 10_000_000 ? HIGH_INCREMENTS : LOW_INCREMENTS;
}

export function getNextBidAmount(
  player: Player,
  auctionState: AuctionState,
  increment?: number,
): number {
  if (auctionState.currentBid === null) {
    return player.basePrice;
  }
  const allowed = getAllowedIncrements(auctionState.currentBid);
  const chosen =
    increment !== undefined && allowed.includes(increment) ? increment : (allowed[0] ?? BID_INCREMENTS[0]);
  return auctionState.currentBid + chosen;
}

export function validateBidPlacement({
  room,
  auctionState,
  team,
  teamSquadCount,
  now,
  increment,
}: {
  room: Room;
  auctionState: AuctionState;
  team: Team;
  teamSquadCount: number;
  now: Date;
  increment?: number;
}) {
  if (auctionState.phase !== "LIVE") {
    throw new WorkerError("Auction is not live.", 400, "INVALID_PHASE");
  }
  if (!auctionState.currentPlayerId) {
    throw new WorkerError("No player is currently on the block.", 400, "NO_ACTIVE_PLAYER");
  }
  if (!auctionState.expiresAt || new Date(auctionState.expiresAt).getTime() <= now.getTime()) {
    throw new WorkerError("Bidding time has ended for this player.", 400, "TIMER_EXPIRED");
  }
  if (auctionState.currentTeamId === team.id) {
    throw new WorkerError("Highest bidder cannot bid again immediately.", 400, "DUPLICATE_BID");
  }
  if (teamSquadCount >= team.squadLimit) {
    throw new WorkerError("Team squad is already full.", 400, "SQUAD_FULL");
  }
  if (auctionState.currentBid !== null && increment !== undefined) {
    const allowed = getAllowedIncrements(auctionState.currentBid);
    if (!allowed.includes(increment)) {
      throw new WorkerError("Invalid bid increment.", 400, "INVALID_INCREMENT");
    }
  }
  return {
    nextExpiresAt: new Date(now.getTime() + room.timerSeconds * 1000).toISOString(),
  };
}

export function getRoundQueue(players: Player[]) {
  return [...players]
    .sort((left, right) => left.orderIndex - right.orderIndex)
    .filter((player) => player.status === "AVAILABLE");
}

export function getNextPlayerInRound(players: Player[], currentPlayerId?: string | null) {
  const queue = getRoundQueue(players);
  if (!currentPlayerId) return queue[0] ?? null;
  const idx = queue.findIndex((p) => p.id === currentPlayerId);
  if (idx === -1) return queue[0] ?? null;
  return queue[idx + 1] ?? null;
}

export function resolveExpiredAuction({
  room,
  auctionState,
  players,
  now,
  forceResolution,
}: {
  room: Room;
  auctionState: AuctionState;
  players: Player[];
  now: Date;
  forceResolution?: boolean;
}) {
  if (auctionState.phase !== "LIVE") {
    throw new WorkerError("Only a live auction can be advanced.", 400, "INVALID_PHASE");
  }
  if (!auctionState.currentPlayerId) {
    throw new WorkerError("No player is currently active.", 400, "NO_ACTIVE_PLAYER");
  }
  if (
    !forceResolution &&
    (!auctionState.expiresAt || new Date(auctionState.expiresAt).getTime() - 2000 > now.getTime())
  ) {
    throw new WorkerError("Timer has not expired yet.", 400, "TIMER_RUNNING");
  }
  const currentPlayer = players.find((player) => player.id === auctionState.currentPlayerId);
  if (!currentPlayer) {
    throw new WorkerError("Current player was not found.", 404, "PLAYER_NOT_FOUND");
  }

  const sold = Boolean(auctionState.currentTeamId && auctionState.currentBid);
  const queueAfterCurrent = getNextPlayerInRound(players, currentPlayer.id);
  const alreadyUnsold = players.filter(
    (p) => p.status === "UNSOLD" && p.id !== currentPlayer.id,
  ).length;
  const willBeUnsoldCount = alreadyUnsold + (sold ? 0 : 1);

  const atMaxRound = auctionState.currentRound >= MAX_AUCTION_ROUNDS;
  const shouldGoToRoundEnd = !queueAfterCurrent && willBeUnsoldCount > 0 && !atMaxRound;
  const nextPlayer = shouldGoToRoundEnd ? null : (queueAfterCurrent ?? null);
  const nextPhase: AuctionPhase = shouldGoToRoundEnd
    ? "ROUND_END"
    : nextPlayer
      ? "LIVE"
      : "COMPLETED";

  return {
    sold,
    currentPlayer,
    nextRound: auctionState.currentRound,
    nextPlayerId: nextPlayer?.id ?? null,
    nextPhase,
    expiresAt:
      nextPhase === "LIVE" && nextPlayer
        ? new Date(now.getTime() + room.timerSeconds * 1000).toISOString()
        : null,
    lastEvent: shouldGoToRoundEnd ? "ROUND_END" : sold ? "PLAYER_SOLD" : "PLAYER_UNSOLD",
  };
}

export function buildPausedAuctionState(auctionState: AuctionState, now: Date) {
  if (auctionState.phase !== "LIVE") {
    throw new WorkerError("Auction can only be paused while live.", 400, "INVALID_PHASE");
  }
  if (!auctionState.expiresAt) {
    throw new WorkerError("No active timer to pause.", 400, "NO_ACTIVE_TIMER");
  }
  const pausedRemainingMs = Math.max(
    0,
    new Date(auctionState.expiresAt).getTime() - now.getTime(),
  );
  return {
    ...auctionState,
    phase: "PAUSED" as AuctionPhase,
    expiresAt: null,
    pausedRemainingMs,
    lastEvent: "AUCTION_PAUSED",
  };
}

export function buildResumedAuctionState(room: Room, auctionState: AuctionState, now: Date) {
  if (auctionState.phase !== "PAUSED") {
    throw new WorkerError("Auction is not paused.", 400, "INVALID_PHASE");
  }
  if (!auctionState.currentPlayerId) {
    throw new WorkerError("No player is active to resume.", 400, "NO_ACTIVE_PLAYER");
  }
  const savedMs = auctionState.pausedRemainingMs;
  const remainingMs =
    savedMs != null ? Math.max(1000, savedMs) : room.timerSeconds * 1000;
  return {
    ...auctionState,
    phase: "LIVE" as AuctionPhase,
    expiresAt: new Date(now.getTime() + remainingMs).toISOString(),
    pausedRemainingMs: null,
    lastEvent: "AUCTION_RESUMED",
  };
}
