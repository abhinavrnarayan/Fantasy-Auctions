import type { CareerStats } from "@/lib/domain/career-stats";

export type AuctionPhase =
  | "WAITING"
  | "LIVE"
  | "PAUSED"
  | "ROUND_END"
  | "COMPLETED";

const AUCTION_PHASE_LABELS: Record<AuctionPhase, string> = {
  WAITING: "Not started",
  LIVE: "Auction live",
  PAUSED: "Paused",
  ROUND_END: "Between rounds",
  COMPLETED: "Auction over",
};

export function auctionPhaseLabel(phase: AuctionPhase | string | null | undefined): string {
  if (!phase) return AUCTION_PHASE_LABELS.WAITING;
  return AUCTION_PHASE_LABELS[phase as AuctionPhase] ?? String(phase);
}

export type PlayerStatus = "AVAILABLE" | "SOLD" | "UNSOLD";
export type TradeStatus = "PENDING" | "APPROVED" | "REJECTED" | "EXECUTED";

export interface UserProfile {
  id: string;
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
}

export interface Room {
  id: string;
  code: string;
  name: string;
  purse: number;
  squadSize: number;
  timerSeconds: number;
  bidIncrement: number;
  /** Most retained players per team. 0 = a normal auction; above 0 = a re-auction room. */
  retentionLimit: number;
  ownerId: string;
  createdAt: string;
}

export interface RoomMember {
  roomId: string;
  userId: string;
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  isAdmin: boolean;
  isPlayer: boolean;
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
  status: PlayerStatus;
  stats: Record<string, unknown> | null;
  orderIndex: number;
  currentTeamId: string | null;
  soldPrice: number | null;
  /** When the status last changed (sold, unsold, back in the auction); for the auction feed. */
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

export interface Bid {
  id: string;
  roomId: string;
  playerId: string;
  teamId: string;
  amount: number;
  createdAt: string;
  createdBy: string;
}

export interface SquadEntry {
  id: string;
  roomId: string;
  teamId: string;
  playerId: string;
  purchasePrice: number;
  acquiredInRound: number;
  /** Kept by the team before the auction (re-auction room), not bought in it. */
  isRetained?: boolean;
  createdAt: string;
}

export interface Trade {
  id: string;
  roomId: string;
  teamAId: string;
  teamBId: string;
  playersFromA: string[];
  playersFromB: string[];
  cashFromA: number;
  cashFromB: number;
  status: TradeStatus;
  initiatedBy: string;
  approvedBy: string | null;
  executedAt: string | null;
  createdAt: string;
}

export interface RoundInterest {
  round: number;
  teamId: string;
  playerId: string;
}

export interface TeamScore {
  teamId: string;
  teamName: string;
  totalPoints: number;
  remainingPurse: number;
  squadCount: number;
}

export interface RoomSummary {
  room: Room;
  memberCount: number;
  teamCount: number;
  isAdmin: boolean;
  isPlayer: boolean;
  auctionPhase: AuctionPhase | "WAITING";
}

export interface LobbySnapshot {
  user: UserProfile | null;
  rooms: RoomSummary[];
  hasSupabase: boolean;
}

export interface RoomSnapshot {
  room: Room;
  members: RoomMember[];
  teams: Team[];
  players: Player[];
  auctionState: AuctionState | null;
  user: UserProfile | null;
  currentMember: RoomMember | null;
  squads: SquadEntry[];
  trades: Trade[];
  playerCards: PlayerCards;
}

/** What a room shows of a player besides the name. It comes from the global pool. */
export interface PlayerCard {
  /** Our universal player ID, "PL-3F9A21C0". */
  uid: string;
  /** Our own copy of the photo. */
  photoUrl: string | null;
  /** The source the copy came from; the browser shows whichever loads first. */
  photoLink: string | null;
  /** The IPL team ("CSK"), the former one ("RR (former)"), or "-". */
  team: string;
  career: CareerStats | null;
}

/** By room player ID (Player.id). Sent once with the page, not with live updates. */
export type PlayerCards = Record<string, PlayerCard>;

export interface AuctionSnapshot {
  room: Room;
  playerCards: PlayerCards;
  teams: Team[];
  players: Player[];
  auctionState: AuctionState;
  bids: Bid[];
  squads: SquadEntry[];
  trades: Trade[];
  roundInterests: RoundInterest[];
  user: UserProfile | null;
  currentMember: RoomMember | null;
  members?: RoomMember[];
}

export interface ResultsSnapshot {
  room: Room;
  teams: Team[];
  squads: Array<SquadEntry & { player: Player | null }>;
  playerCards: PlayerCards;
  trades: Trade[];
  leaderboard: TeamScore[];
  currentMember: RoomMember | null;
  members?: RoomMember[];
}

export interface TradeRequest {
  teamAId: string;
  teamBId: string;
  playersFromA: string[];
  playersFromB: string[];
  cashFromA: number;
  cashFromB: number;
}

export interface EmojiReaction {
  emoji: string;
  sentAt: string;
  userName: string;
  context?: string;
}
