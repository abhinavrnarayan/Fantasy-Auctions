import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import type { ZodSchema } from "zod";

import { AppError, asAppError } from "@/lib/domain/errors";
import { isSupabaseTimeout } from "@/lib/supabase/read-limit";

export async function readJson<T>(request: Request, schema: ZodSchema<T>) {
  // A body that is not JSON is the request's fault, not a server error.
  const body = await request.json().catch(() => {
    throw new AppError("The request was not valid. Refresh the page and try again.", 400, "INVALID_INPUT");
  });
  return schema.parse(body);
}

/**
 * Map error code + HTTP status to a user-facing message.
 * They say what went wrong in plain words and never carry internal details; for a
 * server error the raw text is only in the server log (see describeError).
 */
function toClientMessage(status: number, code: string, originalMessage: string): string {
  // Messages that are already safe and user-friendly — pass through as-is
  const safePassthrough = new Set([
    "UNAUTHORIZED",
    "ADMIN_REQUIRED",
    "ROOM_ACCESS_DENIED",
    "TEAM_ACCESS_DENIED",
    "FORBIDDEN",
    "ROOM_NOT_FOUND",
    "PLAYER_NOT_FOUND",
    "TEAM_NOT_FOUND",
    "NOT_FOUND",
    "VERSION_CONFLICT",
    "PRICE_CHANGED",
    "PLAYER_CHANGED",
    "INVALID_PHASE",
    "DUPLICATE_BID",
    "TIMER_EXPIRED",
    "LOW_PURSE",
    "NO_PLAYER",
    "NO_ACTIVE_PLAYER",
    "NO_PLAYERS",
    "NO_TEAMS",
    "NO_FILE",
    "NO_DATA",
    "INVALID_INCREMENT",
    "SQUAD_FULL",
    "INSUFFICIENT_PURSE",
    "AUCTION_ALREADY_STARTED",
    "ACTIVE_PLAYER_LOCKED",
    "ALREADY_HAS_TEAM",
    "AUCTION_LIVE",
    "FEATURE_DISABLED",
    "INVALID_INPUT",
    "INVALID_STATUS",
    "INVALID_TRADE_PLAYERS",
    "MATCH_NOT_FOUND",
    "MAX_ROUNDS_REACHED",
    "MEMBER_REQUIRED",
    "NAME_TAKEN",
    "NEGATIVE_PURSE",
    "NO_ACTIVE_TIMER",
    "NO_AUCTION_STATE",
    "PLAYERS_ALREADY_PRESENT",
    "SHORT_CODE_TAKEN",
    "SQUAD_LIMIT_EXCEEDED",
    "SUPERADMIN_REQUIRED",
    "TEAMS_ALREADY_EXIST",
    "TIMER_RUNNING",
    "VALIDATION_ERROR",
    "DB_UPDATE_NEEDED",
    "ROSTER_NOT_REPLACED",
    "ROOM_NOT_EMPTY",
    "RATE_LIMITED",
    // Global player pool (migration 018)
    "PLAYER_EXISTS",
    "API_NOT_CONFIGURED",
    "BAD_PHOTO_TYPE",
    "PHOTO_TOO_LARGE",
    "POOL_IS_GLOBAL",
    "POOL_EMPTY",
    "BAD_POOL_FILE",
    "LIVE_OUTCOME_UNKNOWN",
    // IPL import job and offline auction upload (migration 019)
    "IPL_FEED_FAILED",
    "NOT_A_PLAYER_LIST",
    "UNKNOWN_PLAYERS",
    "SOLD_TWICE",
    "BAD_PRICE",
    "PURSE_EXCEEDED",
    "SQUAD_FULL",
    "PHOTO_NOT_READ",
    // Re-auction rooms with retained players (migration 023)
    "RETENTION_REFUSED",
    "RETENTION_INVALID",
    "RETENTION_LIMIT_INVALID",
    "NOT_A_REAUCTION_ROOM",
    "NOT_A_ROOM_FILE",
    "IMPORT_REFUSED",
    "IMPORT_INVALID",
    // Match update timer (migration 021)
    "CRON_SECRET_MISSING",
    "TIMER_NEEDS_LIVE_SITE",
  ]);

  // A message written for the user. Only below 500: a server error's text can hold
  // internal details (setting names, database text), so it never goes out as it is.
  if (safePassthrough.has(code) && (status < 500 || SAFE_SERVER_MESSAGES.has(code))) {
    return originalMessage;
  }

  const fixed = FIXED_MESSAGES[code];
  if (fixed) return fixed;

  if (status === 401) return "You need to be signed in to do this.";
  if (status === 403) return "You don't have permission to do this.";
  if (status === 404) return "The item you were looking for could not be found.";
  if (status === 409) return "Someone changed this at the same time. Refresh the page and try again.";

  return failedActionMessage(code) ?? (status >= 500
    ? "Something went wrong on the server. Try again in a moment."
    : "Something went wrong. Please try again.");
}

/** Server errors (5xx) whose own message is written for users and holds nothing internal. */
const SAFE_SERVER_MESSAGES = new Set(["LIVE_OUTCOME_UNKNOWN", "PHOTO_NOT_READ"]);

/** Codes whose message cannot be made from their name. */
const FIXED_MESSAGES: Record<string, string> = {
  ROOM_CREATE_FAILED: "The room could not be created. Try again.",
  ROOM_CODE_FAILED: "No free room code was found. Try again.",
  ROOM_MEMBER_FAILED: "You could not be added to the room. Try again.",
  ROOM_JOIN_FAILED: "You could not join the room. Try again.",
  ROOM_LEAVE_FAILED: "You could not leave the room. Try again.",
  ROOM_POOL_SYNC_FAILED: "The room's player list could not be updated. Try again.",
  AUCTION_INIT_FAILED: "The auction could not be set up. Try again.",
  BID_RPC_EMPTY: "The bid could not be placed. Check the price and try again.",
  BID_FAILED: "The bid could not be placed. Check the price and try again.",
  PLAYER_SALE_FAILED: "The sale could not be saved. Try again.",
  PLAYER_UNSOLD_FAILED: "The unsold result could not be saved. Try again.",
  PHOTO_BUCKET_FAILED: "The photo storage is not ready. Try again in a moment.",
  MISSING_SUPABASE_ENV: "The server is not fully set up yet.",
  FEATURE_DISABLED: "This feature is not switched on for this site.",
  WORKER_ERROR: "The live auction server could not do this. Try again.",
  // Its own message includes the raw reason from the IPL site; that stays in the log.
  IPL_FEED_FAILED: "The IPL site's player data could not be read. Nothing was changed. Try again later.",
  UNEXPECTED_ERROR: "Something went wrong on the server. Try again in a moment.",
};

/** What a "<SUBJECT>_<ACTION>_FAILED" code is about, longest prefix first. */
const SUBJECTS: Array<[string, string]> = [
  ["ROUND_INTEREST", "Your ballot"],
  ["SEASON_STATS", "The season stats"],
  ["MATCH_RESULTS", "The match results"],
  ["TEAM_OWNER", "The team owner"],
  ["SKIP_VOTE", "Your skip vote"],
  ["DB_QUERY", "The data"],
  ["AUCTION", "The auction"],
  ["CATALOG", "The player pool"],
  ["SETTINGS", "The settings"],
  ["MEMBER", "The room members"],
  ["PLAYER", "The player"],
  ["TRADES", "The trades"],
  ["TRADE", "The trade"],
  ["SQUAD", "The squad"],
  ["STATE", "The auction state"],
  ["TIMER", "The match update timer"],
  ["PURSE", "The purse"],
  ["PHOTO", "The photo"],
  ["POINT", "The points"],
  ["TEAM", "The team"],
  ["ROOM", "The room"],
  ["USER", "Your profile"],
  ["BID", "The bid"],
];

const ACTIONS: Record<string, string> = {
  FETCH: "could not be loaded",
  LIST: "could not be loaded",
  COUNT: "could not be counted",
  QUERY: "could not be loaded",
  SAVE: "could not be saved",
  UPDATE: "could not be saved",
  INSERT: "could not be saved",
  WRITE: "could not be saved",
  APPLY: "could not be applied",
  CREATE: "could not be created",
  CREATION: "could not be created",
  IMPORT: "could not be imported",
  DELETE: "could not be deleted",
  CLEAR: "could not be cleared",
  RESET: "could not be reset",
  SYNC: "could not be updated",
  START: "could not be started",
  PAUSE: "could not be paused",
  FINALIZE: "could not be finished",
  COMPLETE: "could not be finished",
  CLAIM: "could not be claimed",
  REORDER: "could not be reordered",
  UPLOAD: "could not be uploaded",
};

/** "TRADE_CREATE_FAILED" -> "The trade could not be created. Try again." */
function failedActionMessage(code: string) {
  const match = /^([A-Z_]+)_([A-Z]+)_FAILED$/.exec(code);
  if (!match) return null;
  const subject = SUBJECTS.find(([prefix]) => match[1] === prefix || match[1]!.startsWith(`${prefix}_`))?.[1];
  const action = ACTIONS[match[2]!];
  return subject && action ? `${subject} ${action}. Try again.` : null;
}

/** Status and body of a failed action, for HTTP responses and socket replies. */
export function describeError(error: unknown) {
  const appError = asAppError(error);

  // Supabase did not answer in time (our read limit or its gateway): say so, as 503.
  if (appError.code === "SERVER_BUSY" || (appError.status >= 500 && isSupabaseTimeout(appError.message))) {
    return {
      status: 503,
      body: { error: "The server is busy. Try again in a moment.", code: "SERVER_BUSY" },
    };
  }

  const clientMessage = toClientMessage(appError.status, appError.code, appError.message);

  // The technical text never goes to the browser: it can hold database or setting
  // details. A server error gets a short reference; the server log keeps the text
  // under the same reference, so a user's report can be found in the logs.
  if (appError.status >= 500) {
    const ref = randomUUID().slice(0, 8);
    console.error(`[error ${ref}] ${appError.code} (${appError.status}): ${appError.message}`);
    return {
      status: appError.status,
      body: { error: `${clientMessage} (Reference: ${ref})`, code: appError.code, ref },
    };
  }

  return {
    status: appError.status,
    body: { error: clientMessage, code: appError.code },
  };
}

export function handleRouteError(error: unknown) {
  const { status, body } = describeError(error);
  return NextResponse.json(body, { status });
}
