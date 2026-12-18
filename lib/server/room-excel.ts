/**
 * The room's Excel file — one format for every room (migration 024).
 *
 *   one sheet per team   the sheet name is the team name; columns Player, Player ID, Price (Rs. Cr)
 *   "Unsold Players"     the players nobody has; read only, the import skips it
 *   "How to fill"        a short help; the import skips it
 *
 * Import: a sheet whose team the room does not have creates that team, with the room purse.
 * In a re-auction room before its start, the file is the list of retained players; otherwise it
 * is the whole result of an offline auction. The members' "Player list (Excel)" is another file
 * (auction-sheet.ts).
 */
import * as XLSX from "xlsx";

import { AppError } from "@/lib/domain/errors";
import type { Room } from "@/lib/domain/types";
import { listCatalog } from "@/lib/server/player-pool";
import { isMissingRpc } from "@/lib/server/rpc";
import { normalizeName } from "@/lib/server/score-push";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { formatCurrencyShort, uniqueShortCode } from "@/lib/utils";
import { excelSheetNames } from "@/lib/utils/sheet-names";

export const UNSOLD_SHEET = "Unsold Players";
export const HELP_SHEET = "How to fill";
const PRICE = "Price (Rs. Cr)";
const BASE = "Base price (Rs. Cr)";
const SKIPPED = new Set([UNSOLD_SHEET, HELP_SHEET].map((n) => n.toLowerCase()));
/** Rows that the old export wrote under each team; they are not players. */
const OLD_LABELS = new Set(["remaining purse", "team name"]);

const crores = (rupees: number) => Math.round(rupees / 100_000) / 100;

/** A price cell in rupees. A number is crores; "75 L", "2 Cr" and "Rs. 1.5 Cr" also work. Empty → null, unreadable → NaN. */
export function priceCell(raw: unknown): number | null {
  if (raw == null || String(raw).trim() === "") return null;
  if (typeof raw === "number") return raw >= 0 ? Math.round(raw * 10_000_000) : NaN;
  const value = String(raw).replace(/₹|rs\.?|,|\s/gi, "").toUpperCase();
  const unit = value.match(/(CRORES?|CR|LAKHS?|LACS?|L)$/)?.[0] ?? "";
  const amount = Number(value.slice(0, value.length - unit.length));
  if (!value || !Number.isFinite(amount) || amount < 0) return NaN;
  return Math.round(amount * (unit.startsWith("L") ? 100_000 : 10_000_000));
}

/** A ≤4-letter short code from a team name. */
function shortCodeOf(name: string): string {
  const initials = name.split(/\s+/).map((w) => w[0]?.toUpperCase() ?? "").join("").slice(0, 4);
  return initials || name.slice(0, 3).toUpperCase();
}

export type ImportMode = "auction" | "retention";

export interface ExcelContext {
  mode: ImportMode;
  purse: number;
  squadSize: number;
  retentionLimit: number;
  lots: Array<{ id: string; name: string; status: string; basePrice: number; uid: string | null }>;
  teams: Array<{ id: string; name: string; shortCode: string; squadLimit: number; purseRemaining: number }>;
  squad: Array<{ teamId: string; playerId: string; price: number; retained: boolean }>;
}

export async function loadExcelContext(room: Room): Promise<ExcelContext> {
  const admin = getSupabaseAdminClient();
  const [lots, teams, squad, state, catalog] = await Promise.all([
    admin.from("players").select("id, name, status, base_price, catalog_player_id").eq("room_id", room.id).order("order_index"),
    // Teams made by one import share created_at; the id breaks the tie, so the export and a
    // later import number twin sheet names ("Alpha", "Alpha 2") the same way.
    admin.from("teams").select("id, name, short_code, squad_limit, purse_remaining").eq("room_id", room.id).order("created_at").order("id"),
    admin.from("squad").select("team_id, player_id, purchase_price, is_retained").eq("room_id", room.id),
    admin.from("auction_state").select("phase").eq("room_id", room.id).maybeSingle(),
    listCatalog(),
  ]);
  const failed = lots.error ?? teams.error ?? squad.error ?? state.error;
  if (failed) throw new AppError(failed.message, 500, "DB_QUERY_FAILED");
  const uids = new Map(catalog.map((p) => [p.id, p.uid]));
  const phase = (state.data?.phase as string | undefined) ?? "WAITING";
  return {
    mode: room.retentionLimit > 0 && phase === "WAITING" ? "retention" : "auction",
    purse: room.purse,
    squadSize: room.squadSize,
    retentionLimit: room.retentionLimit,
    lots: (lots.data ?? []).map((l) => ({
      id: String(l.id),
      name: String(l.name),
      status: String(l.status),
      basePrice: Number(l.base_price),
      uid: (l.catalog_player_id && uids.get(String(l.catalog_player_id))) || null,
    })),
    teams: (teams.data ?? []).map((t) => ({
      id: String(t.id),
      name: String(t.name),
      shortCode: String(t.short_code),
      squadLimit: Number(t.squad_limit),
      purseRemaining: Number(t.purse_remaining),
    })),
    squad: (squad.data ?? []).map((s) => ({
      teamId: String(s.team_id),
      playerId: String(s.player_id),
      price: Number(s.purchase_price),
      retained: s.is_retained === true,
    })),
  };
}

/** The sheet name of each team, in the order of ctx.teams. Export and import use the same names. */
const teamSheetNames = (ctx: ExcelContext) => excelSheetNames(ctx.teams.map((t) => t.name), [UNSOLD_SHEET, HELP_SHEET]);

export function buildRoomExcel(ctx: ExcelContext): Buffer {
  const lotById = new Map(ctx.lots.map((l) => [l.id, l]));
  const wb = XLSX.utils.book_new();
  const sheet = (rows: unknown[][], widths: number[]) => {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws["!cols"] = widths.map((wch) => ({ wch }));
    return ws;
  };
  const sold = new Set(ctx.squad.map((s) => s.playerId));
  XLSX.utils.book_append_sheet(
    wb,
    sheet([["Player", "Player ID", BASE], ...ctx.lots.filter((l) => !sold.has(l.id)).map((l) => [l.name, l.uid ?? "", crores(l.basePrice)])], [28, 14, 18]),
    UNSOLD_SHEET,
  );
  const names = teamSheetNames(ctx);
  ctx.teams.forEach((team, i) => {
    const rows = ctx.squad
      .filter((s) => s.teamId === team.id)
      .map((s) => [lotById.get(s.playerId)?.name ?? "", lotById.get(s.playerId)?.uid ?? "", crores(s.price)]);
    XLSX.utils.book_append_sheet(wb, sheet([["Player", "Player ID", PRICE], ...rows], [28, 14, 16]), names[i]!);
  });
  XLSX.utils.book_append_sheet(
    wb,
    sheet(
      [
        ["How to fill this file"],
        ["One sheet per team. The sheet name is the team name. Add a sheet to add a team."],
        ["On a team sheet, one row per player: Player, Player ID, Price (Rs. Cr). Example: Virat Kohli | PL-… | 21"],
        ["The player is found by the Player ID, then by the exact name. A blank price uses the base price."],
        ["Prices are in crores: 1.5 = Rs. 1.5 Cr. You can also write 75 L."],
        ["Copy players from the Unsold Players sheet. The import skips that sheet and this one."],
        ["Each team's purse = the room purse minus the prices on its sheet."],
      ],
      [110],
    ),
    HELP_SHEET,
  );
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

export interface SheetTeam {
  sheet: string;
  rows: Array<{ row: number; player: string; playerId: string; price: number | null }>;
}

/** The team sheets of a file. Throws a plain-words AppError when the file cannot be used. */
export function readRoomExcel(data: ArrayBuffer): SheetTeam[] {
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(new Uint8Array(data), { type: "array" });
  } catch {
    throw new AppError("The file could not be read. Upload an .xlsx file.", 400, "NOT_A_ROOM_FILE");
  }
  const cell = (row: Record<string, unknown>, column: string) =>
    Object.entries(row).find(([key]) => key.trim().toLowerCase() === column.toLowerCase())?.[1] ?? "";
  const sheets: SheetTeam[] = [];
  for (const name of wb.SheetNames) {
    if (SKIPPED.has(name.trim().toLowerCase())) continue;
    const ws = wb.Sheets[name]!;
    const header = (XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, blankrows: false })[0] ?? []).map((h) => String(h ?? "").trim().toLowerCase());
    if (header.length && !header.includes("player") && !header.includes("player id")) {
      throw new AppError(
        `Sheet "${name}" has no Player column. Each team sheet needs the columns Player, Player ID and ${PRICE}. Nothing was changed.`,
        400,
        "NOT_A_ROOM_FILE",
      );
    }
    const rows = XLSX.utils
      .sheet_to_json<Record<string, unknown>>(ws, { defval: "" })
      .map((r, i) => ({
        row: i + 2,
        player: String(cell(r, "Player")).trim(),
        playerId: String(cell(r, "Player ID")).trim(),
        // The new column, or an older file's "Price (Rs.L)" (lakhs).
        price: cell(r, PRICE) !== "" ? priceCell(cell(r, PRICE)) : cell(r, "Price (Rs.L)") !== "" ? priceCell(`${cell(r, "Price (Rs.L)")} L`) : priceCell(cell(r, "Price")),
      }))
      .filter((r) => (r.player || r.playerId || r.price != null) && !OLD_LABELS.has(r.player.toLowerCase()));
    sheets.push({ sheet: name.trim(), rows });
  }
  return sheets;
}

export interface ExcelPlan {
  mode: ImportMode;
  teams: Array<{ sheet: string; name: string; isNew: boolean; shortCode: string; players: number; spent: number; purseLeft: number }>;
  sales: Array<{ playerId: string; playerName: string; teamName: string; price: number }>;
  errors: Array<{ sheet: string | null; row: number | null; message: string }>;
}

/** What the file would do, and every reason it cannot. Nothing is saved here. */
export function planRoomExcel(sheets: SheetTeam[], ctx: ExcelContext): ExcelPlan {
  const errors: ExcelPlan["errors"] = [];
  const bySheet = new Map<string, ExcelContext["teams"][number]>();
  teamSheetNames(ctx).forEach((n, i) => bySheet.set(n.toLowerCase(), ctx.teams[i]!));
  for (const t of ctx.teams) if (!bySheet.has(t.name.toLowerCase())) bySheet.set(t.name.toLowerCase(), t);
  const codes = new Set(ctx.teams.map((t) => t.shortCode.toUpperCase()));
  const lotByUid = new Map(ctx.lots.flatMap((l) => (l.uid ? [[l.uid.toUpperCase(), l] as const] : [])));
  const lotsByName = new Map<string, ExcelContext["lots"]>();
  for (const l of ctx.lots) lotsByName.set(normalizeName(l.name), [...(lotsByName.get(normalizeName(l.name)) ?? []), l]);
  const retainedNow = new Set(ctx.squad.filter((s) => s.retained).map((s) => s.playerId));
  const seenAt = new Map<string, string>();
  const usedTeams = new Map<string, string>();
  const teams: ExcelPlan["teams"] = [];
  const sales: ExcelPlan["sales"] = [];

  for (const s of sheets) {
    const existing = bySheet.get(s.sheet.toLowerCase());
    const name = existing?.name ?? s.sheet;
    if (!name) {
      errors.push({ sheet: s.sheet, row: null, message: "A sheet has no name. The sheet name is the team name." });
      continue;
    }
    if (usedTeams.has(name)) {
      errors.push({ sheet: s.sheet, row: null, message: `Sheets "${usedTeams.get(name)}" and "${s.sheet}" are both team ${name}. Use one sheet per team.` });
      continue;
    }
    usedTeams.set(name, s.sheet);
    const mine: ExcelPlan["sales"] = [];
    for (const r of s.rows) {
      const where = { sheet: s.sheet, row: r.row };
      const label = r.player || r.playerId || "(no name)";
      const sameName = lotsByName.get(normalizeName(r.player)) ?? [];
      const lot = (r.playerId && lotByUid.get(r.playerId.toUpperCase())) || (sameName.length === 1 ? sameName[0] : undefined);
      if (!lot) {
        errors.push({ ...where, message: sameName.length > 1 ? `"${label}" matches more than one player. Fill in the Player ID.` : `"${label}" is not in this room's player pool. Fix the name or the Player ID.` });
        continue;
      }
      if (Number.isNaN(r.price)) {
        errors.push({ ...where, message: `The price of ${lot.name} is not a number. Write crores, for example 1.5.` });
        continue;
      }
      if (seenAt.has(lot.id)) {
        errors.push({ ...where, message: `${lot.name} is also on ${seenAt.get(lot.id)}. A player can be on one team only.` });
        continue;
      }
      if (ctx.mode === "retention" && lot.status !== "AVAILABLE" && !retainedNow.has(lot.id)) {
        errors.push({ ...where, message: `${lot.name} is already taken, so he cannot be retained.` });
        continue;
      }
      seenAt.set(lot.id, `sheet "${s.sheet}", row ${r.row}`);
      mine.push({ playerId: lot.id, playerName: lot.name, teamName: name, price: r.price ?? lot.basePrice });
    }

    const spent = mine.reduce((sum, x) => sum + x.price, 0);
    const squadLimit = existing?.squadLimit ?? ctx.squadSize;
    // Retention keeps the team's other players and spending; an auction result starts again from the room purse.
    const others = ctx.mode === "retention" && existing ? ctx.squad.filter((x) => x.teamId === existing.id && !x.retained) : [];
    const purseFree =
      ctx.mode === "retention" && existing
        ? existing.purseRemaining + ctx.squad.filter((x) => x.teamId === existing.id && x.retained).reduce((sum, x) => sum + x.price, 0)
        : ctx.purse;
    if (ctx.mode === "retention" && mine.length > ctx.retentionLimit) {
      errors.push({ sheet: s.sheet, row: null, message: `${name} has ${mine.length} retained players; the most is ${ctx.retentionLimit}. Remove ${mine.length - ctx.retentionLimit}.` });
    }
    if (mine.length + others.length > squadLimit) {
      errors.push({ sheet: s.sheet, row: null, message: `${name} has ${mine.length + others.length} players; the squad size is ${squadLimit}.` });
    }
    if (spent > purseFree) {
      errors.push({ sheet: s.sheet, row: null, message: `${name} spends ${formatCurrencyShort(spent)}, more than the purse of ${formatCurrencyShort(purseFree)}.` });
    }
    const shortCode = existing?.shortCode ?? uniqueShortCode(shortCodeOf(name), codes);
    teams.push({ sheet: s.sheet, name, isNew: !existing, shortCode, players: mine.length, spent, purseLeft: purseFree - spent });
    sales.push(...mine);
  }
  return { mode: ctx.mode, teams, sales, errors };
}

/** Apply a clean plan in one database transaction. */
export async function applyRoomExcel(roomId: string, plan: ExcelPlan) {
  const { data, error } = await getSupabaseAdminClient().rpc("import_room_excel", {
    p_room_id: roomId,
    p_new_teams: plan.teams.filter((t) => t.isNew).map((t) => ({ name: t.name, short_code: t.shortCode })),
    p_sales: plan.sales.map((s) => ({ player_id: s.playerId, team_name: s.teamName, price: s.price })),
    p_mode: plan.mode,
  });
  if (error) {
    // RT001 is the database's own refusal: its message is written for the user.
    if (error.code === "RT001") throw new AppError(`${error.message} Nothing was changed.`, 400, "IMPORT_REFUSED");
    if (isMissingRpc(error)) {
      throw new AppError("The database needs an update (migration 024) before a file can be imported. Nothing was changed.", 400, "DB_UPDATE_NEEDED");
    }
    console.error("[import_room_excel]", error.message);
    throw new AppError("The file could not be saved. Nothing was changed.", 500, "IMPORT_NOT_SAVED");
  }
  return data as { mode: ImportMode; new_teams: number; players: number };
}
