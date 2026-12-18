/**
 * Retained players of a re-auction room (migration 023).
 *
 * The three ways to set them (pick, drag and drop, Excel) all end in saveRetentions().
 * checkRetentions() gives the plain-words reasons a list is refused, with names, so the
 * screen and the Excel check can show them. The database function repeats the hard
 * rules (same room, free player, limits, purse) as the last guard.
 */
import { AppError } from "@/lib/domain/errors";
import { listCatalog } from "@/lib/server/player-pool";
import { isMissingRpc } from "@/lib/server/rpc";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { formatCurrencyShort } from "@/lib/utils";

/** What every input method hands to the save: a player, the team that keeps him, a price in rupees. */
export interface Retention {
  playerId: string;
  teamId: string;
  price: number;
}

export interface RetentionLot {
  id: string;
  name: string;
  role: string;
  status: string;
  basePrice: number;
  /** Universal player ID (PL-XXXXXXXX), when the lot is linked to the pool. */
  uid: string | null;
  /** True when the lot can be retained now: still in the pool, or retained already (a new list replaces it). */
  free: boolean;
}

export interface RetentionTeam {
  id: string;
  name: string;
  shortCode: string;
  squadLimit: number;
  /** Purse the team has before any retention: what is left plus what retention already took. */
  purseFree: number;
  /** Squad rows that are not retentions; they count against the squad size. */
  otherSquad: number;
}

export interface RetentionContext {
  limit: number;
  lots: RetentionLot[];
  teams: RetentionTeam[];
  /** What is saved now. */
  current: Retention[];
}

/** Plain-words reasons the list is refused. An empty list means it can be saved. */
export function checkRetentions(list: Retention[], ctx: RetentionContext): string[] {
  const errors: string[] = [];
  const lots = new Map(ctx.lots.map((l) => [l.id, l]));
  const teams = new Map(ctx.teams.map((t) => [t.id, t]));
  const seen = new Set<string>();

  for (const item of list) {
    const lot = lots.get(item.playerId);
    const team = teams.get(item.teamId);
    if (!lot) errors.push("A player on the list is not in this room's player pool.");
    else if (seen.has(lot.id)) errors.push(`${lot.name} is on the list more than once.`);
    else if (!lot.free) errors.push(`${lot.name} is already taken, so he cannot be retained.`);
    if (lot) seen.add(lot.id);
    if (!team) errors.push(`${lot?.name ?? "A player"} is on a team that is not in this room.`);
    if (!Number.isInteger(item.price) || item.price < 0) errors.push(`${lot?.name ?? "A player"} has a retention price that is not valid.`);
  }

  for (const team of ctx.teams) {
    const mine = list.filter((r) => r.teamId === team.id);
    if (mine.length === 0) continue;
    if (mine.length > ctx.limit) {
      errors.push(`${team.name} has ${mine.length} retained players; the most is ${ctx.limit}. Remove ${mine.length - ctx.limit}.`);
    }
    if (mine.length + team.otherSquad > team.squadLimit) {
      errors.push(`${team.name} would have ${mine.length + team.otherSquad} players; the squad size is ${team.squadLimit}.`);
    }
    const spent = mine.reduce((sum, r) => sum + (Number.isFinite(r.price) ? r.price : 0), 0);
    if (spent > team.purseFree) {
      errors.push(`${team.name} would spend ${formatCurrencyShort(spent)}, more than its purse of ${formatCurrencyShort(team.purseFree)}.`);
    }
  }
  return [...new Set(errors)];
}

/** Everything the checks need, read fresh from the database. */
export async function loadRetentionContext(roomId: string, limit: number): Promise<RetentionContext> {
  const admin = getSupabaseAdminClient();
  const [lots, teams, squad, catalog] = await Promise.all([
    admin.from("players").select("id, name, role, status, base_price, catalog_player_id").eq("room_id", roomId).order("order_index"),
    admin.from("teams").select("id, name, short_code, squad_limit, purse_remaining").eq("room_id", roomId).order("created_at"),
    admin.from("squad").select("team_id, player_id, purchase_price, is_retained").eq("room_id", roomId),
    listCatalog(),
  ]);
  const failed = lots.error ?? teams.error ?? squad.error;
  if (failed) throw new AppError(failed.message, 500, "DB_QUERY_FAILED");

  const uids = new Map(catalog.map((p) => [p.id, p.uid]));
  const squadRows = squad.data ?? [];
  const retainedRows = squadRows.filter((s) => s.is_retained === true);
  const retainedIds = new Set(retainedRows.map((s) => String(s.player_id)));

  return {
    limit,
    lots: (lots.data ?? []).map((l) => ({
      id: String(l.id),
      name: String(l.name),
      role: String(l.role),
      status: String(l.status),
      basePrice: Number(l.base_price),
      uid: (l.catalog_player_id && uids.get(String(l.catalog_player_id))) || null,
      free: l.status === "AVAILABLE" || retainedIds.has(String(l.id)),
    })),
    teams: (teams.data ?? []).map((t) => {
      const mine = retainedRows.filter((s) => s.team_id === t.id);
      return {
        id: String(t.id),
        name: String(t.name),
        shortCode: String(t.short_code),
        squadLimit: Number(t.squad_limit),
        purseFree: Number(t.purse_remaining) + mine.reduce((sum, s) => sum + Number(s.purchase_price), 0),
        otherSquad: squadRows.filter((s) => s.team_id === t.id && s.is_retained !== true).length,
      };
    }),
    current: retainedRows.map((s) => ({ playerId: String(s.player_id), teamId: String(s.team_id), price: Number(s.purchase_price) })),
  };
}

/** Replace every retention of the room, all or nothing. */
export async function saveRetentions(roomId: string, list: Retention[]) {
  const { data, error } = await getSupabaseAdminClient().rpc("save_room_retentions", {
    p_room_id: roomId,
    p_retentions: list.map((r) => ({ player_id: r.playerId, team_id: r.teamId, price: r.price })),
  });
  if (error) {
    // RT001 is the database's own refusal: its message is written for the user.
    if (error.code === "RT001") throw new AppError(`${error.message} Nothing was changed.`, 400, "RETENTION_REFUSED");
    if (isMissingRpc(error)) {
      throw new AppError("The database needs an update (migration 023) before retained players can be saved. Nothing was changed.", 400, "DB_UPDATE_NEEDED");
    }
    console.error("[save_room_retentions]", error.message);
    throw new AppError("The retained players could not be saved. Nothing was changed.", 500, "RETENTION_NOT_SAVED");
  }
  return data as { retained: number };
}
