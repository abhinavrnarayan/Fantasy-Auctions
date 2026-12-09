import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import * as XLSX from "xlsx";

import { AppError } from "@/lib/domain/errors";
import { handleRouteError } from "@/lib/server/api";
import { requireApiUser } from "@/lib/server/auth";
import { requireRoomAdmin, invalidateRoomCache } from "@/lib/server/room";
import { syncRoomFromCatalog } from "@/lib/server/player-pool";
import { replaceRoomRoster, type RosterPlayer } from "@/lib/server/room-roster";
import { uniqueShortCode } from "@/lib/utils";

// ── Price parsing ────────────────────────────────────────────────────────────

/** Parse a string like "₹25 L", "₹10.5 Cr", "₹150 Cr" → rupees */
function parsePriceString(raw: unknown): number {
  if (typeof raw === "number") return Math.round(raw * 100_000); // treat numbers as lakhs
  if (typeof raw !== "string" || !raw) return 0;
  const cleaned = raw.replace(/₹|,|\s/g, "").toUpperCase();
  if (cleaned.endsWith("CR")) return Math.round(parseFloat(cleaned) * 10_000_000);
  if (cleaned.endsWith("L")) return Math.round(parseFloat(cleaned) * 100_000);
  return parseInt(cleaned, 10) || 0;
}

/** Numeric lakhs column → rupees */
function lakhsToRupees(lakhs: unknown): number {
  return typeof lakhs === "number" ? Math.round(lakhs * 100_000) : 0;
}

/** Derive a ≤4-char short code from a team name */
function getShortCode(name: string): string {
  const initials = name
    .split(/\s+/)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("")
    .slice(0, 4);
  return initials || name.slice(0, 3).toUpperCase();
}

// ── Sheet parsers ────────────────────────────────────────────────────────────

interface ParsedTeam {
  name: string;
  shortCode: string;
  purseRemaining: number;
  players: Array<{ name: string; role: string; iplTeam: string; soldPrice: number }>;
}

/**
 * Team sheet format:
 *   Row 0 (header): #, Player, Role, IPL Team, Price, Price (₹L), Points
 *   Data rows: number, name, role, iplTeam, priceStr, priceLakhs, points
 *   Summary rows: "", "REMAINING PURSE", ..., "", priceLakhs, ...
 *                 "", "TEAM NAME", full name (a sheet name cannot hold every name)
 */
function parseTeamSheet(ws: XLSX.WorkSheet, sheetName: string): ParsedTeam {
  const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: "" });
  const players: ParsedTeam["players"] = [];
  let purseRemaining = 0;
  let teamName = sheetName;

  for (const row of rows.slice(1)) {
    const [num, player, role, iplTeam, , priceLakhs] = row as unknown[];
    if (typeof player === "string" && player === "REMAINING PURSE") {
      purseRemaining = lakhsToRupees(priceLakhs);
      continue;
    }
    if (player === "TEAM NAME") {
      teamName = String(role ?? "").trim() || sheetName;
      continue;
    }
    if (typeof num !== "number" || !player) continue;
    players.push({
      name: String(player).trim(),
      role: String(role ?? "").trim(),
      iplTeam: String(iplTeam ?? "").trim(),
      soldPrice: lakhsToRupees(priceLakhs),
    });
  }

  return { name: teamName, shortCode: getShortCode(teamName), purseRemaining, players };
}

/**
 * Unsold sheet format:
 *   Row 0 (header): #, Player, Role, IPL Team, Base Price
 *   Data rows: number, name, role, iplTeam, basePriceStr
 */
function parseUnsoldSheet(ws: XLSX.WorkSheet): Array<{ name: string; role: string; iplTeam: string; basePrice: number }> {
  const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: "" });
  const players = [];
  for (const row of rows.slice(1)) {
    const [num, player, role, iplTeam, baseStr] = row as unknown[];
    if (typeof num !== "number" || !player) continue;
    players.push({
      name: String(player).trim(),
      role: String(role ?? "").trim(),
      iplTeam: String(iplTeam ?? "").trim(),
      basePrice: parsePriceString(baseStr),
    });
  }
  return players;
}

// ── Route handler ────────────────────────────────────────────────────────────

export const dynamic = "force-dynamic";

const UNSOLD_SHEET_NAMES = ["Unsold Players", "Excel", "Unsold"] as const;

function isTeamSheet(ws: XLSX.WorkSheet) {
  return XLSX.utils
    .sheet_to_json<unknown[]>(ws, { header: 1, defval: "" })
    .some((row) => row[1] === "REMAINING PURSE");
}

function findUnsoldSheetName(wb: XLSX.WorkBook) {
  return (
    wb.SheetNames.find(
      (name) =>
        UNSOLD_SHEET_NAMES.some((candidate) => candidate.toLowerCase() === name.toLowerCase()) &&
        !isTeamSheet(wb.Sheets[name]!),
    ) ?? null
  );
}

export async function POST(
  request: Request,
  context: { params: Promise<{ code: string }> },
) {
  try {
    const { code } = await context.params;
    const authUser = await requireApiUser();
    const { room } = await requireRoomAdmin(code, authUser.id);

    // Parse file from multipart form
    const form = await request.formData();
    const file = form.get("file") as File | null;
    if (!file) throw new AppError("No file uploaded.", 400, "NO_FILE");

    const buffer = await file.arrayBuffer();
    const wb = XLSX.read(new Uint8Array(buffer), { type: "array" });

    const unsoldSheetName = findUnsoldSheetName(wb);
    const teamSheetNames = wb.SheetNames.filter((n) => n !== unsoldSheetName);

    if (teamSheetNames.length === 0) {
      throw new AppError(
        "No team sheets found. Expected one sheet per team plus an 'Unsold Players' sheet.",
        400,
        "NO_TEAMS",
      );
    }

    // Initials collide ("Malabar Magic" / "Mumbai Mavericks"), and the database
    // refuses a repeated code. Make them unique before anything is deleted.
    const takenCodes = new Set<string>();
    const teams = teamSheetNames
      .map((name) => parseTeamSheet(wb.Sheets[name]!, name))
      .map((team) => ({ ...team, shortCode: uniqueShortCode(team.shortCode, takenCodes) }));

    const unsoldPlayers = unsoldSheetName && wb.Sheets[unsoldSheetName]
      ? parseUnsoldSheet(wb.Sheets[unsoldSheetName]!)
      : [];

    const DEFAULT_BASE = 2_500_000; // ₹25L fallback base price
    let orderIndex = 0;

    const soldRows: RosterPlayer[] = teams.flatMap((team) =>
      team.players.map((p) => ({
        name: p.name,
        role: p.role,
        base_price: DEFAULT_BASE,
        status: "SOLD" as const,
        stats: p.iplTeam ? { ipl_team: p.iplTeam } : null,
        order_index: ++orderIndex,
        team_name: team.name,
        sold_price: p.soldPrice,
      })),
    );

    const unsoldRows: RosterPlayer[] = unsoldPlayers.map((p) => ({
      name: p.name,
      role: p.role,
      base_price: p.basePrice || DEFAULT_BASE,
      status: "AVAILABLE" as const,
      stats: p.iplTeam ? { ipl_team: p.iplTeam } : null,
      order_index: ++orderIndex,
      team_name: null,
      sold_price: null,
    }));

    // Old data is removed and the new data added in one transaction.
    const hasRemainingAuctionPool = unsoldRows.length > 0;
    const saved = await replaceRoomRoster(
      room.id,
      teams.map((t) => ({
        name: t.name,
        short_code: t.shortCode,
        purse_remaining: t.purseRemaining,
        squad_limit: room.squadSize || 25,
      })),
      [...soldRows, ...unsoldRows],
      hasRemainingAuctionPool
        ? { phase: "WAITING", event: "RESULTS_IMPORTED_WAITING" }
        : { phase: "COMPLETED", event: "RESULTS_IMPORTED" },
    );

    // Link the imported players to the global pool by name so global stats reach
    // them. add:false — an imported auction keeps exactly the sheet's players.
    const pool = await syncRoomFromCatalog(room.id, room.code, { add: false });

    await invalidateRoomCache(room.id, room.code);
    revalidatePath(`/room/${room.code}`);
    revalidatePath(`/auction/${room.code}`);
    revalidatePath(`/results/${room.code}`);

    return NextResponse.json({
      ok: true,
      teams: saved.teams,
      soldPlayers: saved.squad,
      unsoldPlayers: unsoldRows.length,
      readyToContinue: hasRemainingAuctionPool,
      linkedToPool: pool.linked,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
