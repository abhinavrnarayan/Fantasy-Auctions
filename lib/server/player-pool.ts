/**
 * lib/server/player-pool.ts
 *
 * The global player pool (migration 018). Only the superadmin changes it.
 * Rooms get it as auction lots through sync_room_from_catalog().
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { AppError } from "@/lib/domain/errors";
import { invalidateRoomCache } from "@/lib/server/room";
import { normalizeName } from "@/lib/server/score-push";
import { fetchSeriesSquadPlayers, findIPLSeries } from "@/lib/server/webscrape/rapidapi";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

// ── Settings ─────────────────────────────────────────────────────────────────

export interface PoolSettings {
  /** Season that new rooms and the stats job use, e.g. "2027". */
  season: string;
  /** The daily stats job runs only when this is on. */
  cronEnabled: boolean;
  /** Cricbuzz series of the season. Saved so the job does not spend calls looking it up. */
  cricbuzzSeriesId: string | null;
  /** Season dates (YYYY-MM-DD). Outside them the job makes no API calls. */
  seasonStart: string | null;
  seasonEnd: string | null;
}

const SETTINGS_KEY = "player_pool";

export async function getPoolSettings(): Promise<PoolSettings> {
  const admin = getSupabaseAdminClient();
  const { data, error } = await admin.from("app_settings").select("value").eq("key", SETTINGS_KEY).maybeSingle();
  if (error) throw new AppError(error.message, 500, "SETTINGS_FETCH_FAILED");
  const value = (data?.value ?? {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return {
    season: text(value.season) ?? "2026",
    cronEnabled: value.cron_enabled !== false,
    cricbuzzSeriesId: text(value.cricbuzz_series_id),
    seasonStart: text(value.season_start),
    seasonEnd: text(value.season_end),
  };
}

export async function updatePoolSettings(patch: Partial<PoolSettings>): Promise<PoolSettings> {
  const current = await getPoolSettings();
  const next = { ...current, ...patch };
  // A new season has its own Cricbuzz series and dates.
  if (patch.season && patch.season !== current.season && !("cricbuzzSeriesId" in patch)) {
    next.cricbuzzSeriesId = null;
    next.seasonStart = null;
    next.seasonEnd = null;
  }
  const admin = getSupabaseAdminClient();
  const { error } = await admin.from("app_settings").upsert(
    {
      key: SETTINGS_KEY,
      value: {
        season: next.season,
        cron_enabled: next.cronEnabled,
        cricbuzz_series_id: next.cricbuzzSeriesId,
        season_start: next.seasonStart,
        season_end: next.seasonEnd,
      },
      updated_at: new Date().toISOString(),
    },
    { onConflict: "key" },
  );
  if (error) throw new AppError(error.message, 500, "SETTINGS_SAVE_FAILED");
  return next;
}

// ── Catalog ──────────────────────────────────────────────────────────────────

export const PLAYER_ROLES = ["Batsman", "Bowler", "All-Rounder", "Wicketkeeper"] as const;

/** Cricbuzz, CSV and old pool roles → the app's four roles. */
export function normalizeRole(raw: string): string {
  const value = raw.toLowerCase().replace(/[\s_-]+/g, "");
  if (value.includes("wk") || value.includes("keeper")) return "Wicketkeeper";
  if (value.includes("allrounder") || value === "ar") return "All-Rounder";
  if (value.includes("bowl")) return "Bowler";
  if (value.includes("bat")) return "Batsman";
  return raw.trim() || "All-Rounder";
}

const TEAM_CODES: Record<string, string> = {
  "chennai super kings": "CSK",
  "mumbai indians": "MI",
  "royal challengers bengaluru": "RCB",
  "royal challengers bangalore": "RCB",
  "kolkata knight riders": "KKR",
  "sunrisers hyderabad": "SRH",
  "rajasthan royals": "RR",
  "gujarat titans": "GT",
  "lucknow super giants": "LSG",
  "delhi capitals": "DC",
  "punjab kings": "PBKS",
};

export function teamCode(name: string | null | undefined): string | null {
  const value = (name ?? "").trim();
  if (!value) return null;
  return TEAM_CODES[value.toLowerCase()] ?? value.toUpperCase().slice(0, 6);
}

export interface CatalogPlayer {
  id: string;
  name: string;
  role: string;
  iplTeam: string | null;
  nationality: string | null;
  basePrice: number | null;
  photoUrl: string | null;
  aliases: string[];
  battingStyle: string | null;
  bowlingStyle: string | null;
  cricbuzzId: string | null;
  isActive: boolean;
  source: string;
  updatedAt: string;
}

export function mapCatalogRow(row: Record<string, unknown>): CatalogPlayer {
  const text = (v: unknown) => (v == null || v === "" ? null : String(v));
  return {
    id: String(row.id),
    name: String(row.name),
    role: String(row.role),
    iplTeam: text(row.ipl_team),
    nationality: text(row.nationality),
    basePrice: row.base_price == null ? null : Number(row.base_price),
    photoUrl: text(row.photo_url),
    aliases: Array.isArray(row.aliases) ? row.aliases.map(String) : [],
    battingStyle: text(row.batting_style),
    bowlingStyle: text(row.bowling_style),
    cricbuzzId: text(row.cricbuzz_id),
    isActive: row.is_active !== false,
    source: String(row.source ?? "manual"),
    updatedAt: String(row.updated_at ?? ""),
  };
}

export async function listCatalog(): Promise<CatalogPlayer[]> {
  const admin = getSupabaseAdminClient();
  const { data, error } = await admin.from("player_catalog").select("*").order("name");
  if (error) throw new AppError(error.message, 500, "CATALOG_FETCH_FAILED");
  return (data ?? []).map((row) => mapCatalogRow(row as Record<string, unknown>));
}

const optionalText = z
  .string()
  .trim()
  .max(120)
  .nullish()
  .transform((v) => (v ? v : null));

export const catalogPlayerSchema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(120),
  role: z.string().trim().min(1, "Role is required.").transform(normalizeRole),
  iplTeam: optionalText,
  nationality: optionalText,
  basePrice: z.number().int().min(0).max(1_000_000_000).nullish().transform((v) => v ?? null),
  photoUrl: z
    .string()
    .trim()
    .max(1000)
    .nullish()
    .transform((v) => (v ? v : null))
    .refine((v) => v === null || /^https:\/\//i.test(v), "Photo URL must start with https://"),
  aliases: z.array(z.string().trim().min(1).max(120)).max(20).optional().default([]),
  battingStyle: optionalText,
  bowlingStyle: optionalText,
  cricbuzzId: optionalText,
  isActive: z.boolean().optional().default(true),
});
export type CatalogPlayerInput = z.input<typeof catalogPlayerSchema>;
type CatalogPlayerValues = z.output<typeof catalogPlayerSchema>;

function toRow(values: CatalogPlayerValues, source?: string) {
  return {
    name: values.name,
    role: values.role,
    ipl_team: values.iplTeam,
    nationality: values.nationality,
    base_price: values.basePrice,
    photo_url: values.photoUrl,
    aliases: values.aliases,
    batting_style: values.battingStyle,
    bowling_style: values.bowlingStyle,
    cricbuzz_id: values.cricbuzzId,
    is_active: values.isActive,
    ...(source ? { source } : {}),
  };
}

export async function createCatalogPlayer(input: CatalogPlayerInput): Promise<CatalogPlayer> {
  const values = catalogPlayerSchema.parse(input);
  const existing = await listCatalog();
  const key = normalizeName(values.name);
  if (existing.some((player) => normalizeName(player.name) === key)) {
    throw new AppError(`A player named "${values.name}" is already in the pool.`, 409, "PLAYER_EXISTS");
  }
  const admin = getSupabaseAdminClient();
  const { data, error } = await admin.from("player_catalog").insert(toRow(values, "manual")).select("*").single();
  if (error) throw new AppError(error.message, 500, "CATALOG_SAVE_FAILED");
  return mapCatalogRow(data as Record<string, unknown>);
}

export async function updateCatalogPlayer(id: string, input: CatalogPlayerInput): Promise<CatalogPlayer> {
  const values = catalogPlayerSchema.parse(input);
  const admin = getSupabaseAdminClient();
  const { data, error } = await admin.from("player_catalog").update(toRow(values)).eq("id", id).select("*").maybeSingle();
  if (error) throw new AppError(error.message, 500, "CATALOG_SAVE_FAILED");
  if (!data) throw new AppError("Player not found.", 404, "NOT_FOUND");
  return mapCatalogRow(data as Record<string, unknown>);
}

export async function setCatalogPhoto(id: string, photoUrl: string | null) {
  const admin = getSupabaseAdminClient();
  const { data, error } = await admin.from("player_catalog").update({ photo_url: photoUrl }).eq("id", id).select("*").maybeSingle();
  if (error) throw new AppError(error.message, 500, "CATALOG_SAVE_FAILED");
  if (!data) throw new AppError("Player not found.", 404, "NOT_FOUND");
  return mapCatalogRow(data as Record<string, unknown>);
}

/** Lots already in rooms keep their data; they only lose the link. */
export async function deleteCatalogPlayer(id: string) {
  const admin = getSupabaseAdminClient();
  const { data, error } = await admin.from("player_catalog").delete().eq("id", id).select("id");
  if (error) throw new AppError(error.message, 500, "CATALOG_DELETE_FAILED");
  if (!data?.length) throw new AppError("Player not found.", 404, "NOT_FOUND");
}

/**
 * Add or update many players. A row matches an existing player by Cricbuzz ID,
 * then by name. Existing photos, prices and nationality are kept when the
 * import has none. Nobody is deleted.
 */
export async function upsertCatalogPlayers(inputs: CatalogPlayerInput[], source: string) {
  const values = inputs.map((input) => catalogPlayerSchema.parse(input));
  const existing = await listCatalog();
  const byCricbuzz = new Map(existing.filter((p) => p.cricbuzzId).map((p) => [p.cricbuzzId!, p]));
  const byName = new Map<string, CatalogPlayer[]>();
  for (const player of existing) {
    const key = normalizeName(player.name);
    byName.set(key, [...(byName.get(key) ?? []), player]);
  }

  const admin = getSupabaseAdminClient();
  const inserts: ReturnType<typeof toRow>[] = [];
  const seen = new Set<string>();
  let updated = 0;
  let skipped = 0;

  for (const value of values) {
    const key = normalizeName(value.name);
    const dedupeKey = value.cricbuzzId ? `cb:${value.cricbuzzId}` : `name:${key}`;
    if (seen.has(dedupeKey)) { skipped += 1; continue; }
    seen.add(dedupeKey);

    const sameName = byName.get(key) ?? [];
    const match = (value.cricbuzzId ? byCricbuzz.get(value.cricbuzzId) : undefined)
      ?? (sameName.length === 1 ? sameName[0] : undefined);

    if (!match) {
      inserts.push(toRow(value, source));
      continue;
    }

    const { error } = await admin
      .from("player_catalog")
      .update({
        name: value.name,
        role: value.role,
        ipl_team: value.iplTeam ?? match.iplTeam,
        nationality: value.nationality ?? match.nationality,
        base_price: value.basePrice ?? match.basePrice,
        photo_url: value.photoUrl ?? match.photoUrl,
        batting_style: value.battingStyle ?? match.battingStyle,
        bowling_style: value.bowlingStyle ?? match.bowlingStyle,
        cricbuzz_id: value.cricbuzzId ?? match.cricbuzzId,
        is_active: true,
      })
      .eq("id", match.id);
    if (error) throw new AppError(error.message, 500, "CATALOG_SAVE_FAILED");
    updated += 1;
  }

  if (inserts.length > 0) {
    const { error } = await admin.from("player_catalog").insert(inserts);
    if (error) throw new AppError(error.message, 500, "CATALOG_SAVE_FAILED");
  }

  return { added: inserts.length, updated, skipped };
}

/** IPL squads from Cricbuzz. Uses one API call per team plus one or two. */
export async function importCricbuzzSquads(season: string) {
  const series = await findIPLSeries(season);
  const squadPlayers = await fetchSeriesSquadPlayers(series.id);
  if (squadPlayers.length === 0) {
    throw new AppError(`Cricbuzz has no squad players for ${series.name} yet.`, 404, "NO_SQUADS");
  }

  // Players who left every squad stay in the catalog but no longer go to new rooms.
  const inSquad = new Set(squadPlayers.map((player) => player.cricbuzzId));
  const result = await upsertCatalogPlayers(
    squadPlayers.map((player) => ({
      name: player.name,
      role: player.role,
      iplTeam: teamCode(player.teamName),
      battingStyle: player.battingStyle,
      bowlingStyle: player.bowlingStyle,
      cricbuzzId: player.cricbuzzId,
    })),
    "cricbuzz",
  );

  const admin = getSupabaseAdminClient();
  const stale = (await listCatalog()).filter((p) => p.cricbuzzId && p.isActive && !inSquad.has(p.cricbuzzId));
  if (stale.length > 0) {
    const { error } = await admin.from("player_catalog").update({ is_active: false }).in("id", stale.map((p) => p.id));
    if (error) throw new AppError(error.message, 500, "CATALOG_SAVE_FAILED");
  }

  // Image IDs go in a second pass: the shared upsert does not know the column.
  for (const player of squadPlayers.filter((p) => p.imageId)) {
    await admin.from("player_catalog").update({ cricbuzz_image_id: player.imageId }).eq("cricbuzz_id", player.cricbuzzId);
  }

  await updatePoolSettings({
    season,
    cricbuzzSeriesId: series.id,
    seasonStart: series.startDate,
    seasonEnd: series.endDate,
  });

  return { ...result, deactivated: stale.length, series: series.name, squadPlayers: squadPlayers.length };
}

// ── Rooms ────────────────────────────────────────────────────────────────────

export interface RoomSyncResult {
  linked: number;
  added: number;
  phase: string;
}

/** Link the room's lots to the catalog and, before the auction, add missing players. */
export async function syncRoomFromCatalog(
  roomId: string,
  roomCode: string,
  { add = true }: { add?: boolean } = {},
): Promise<RoomSyncResult> {
  const admin = getSupabaseAdminClient();
  const { data, error } = await admin.rpc("sync_room_from_catalog", { p_room_id: roomId, p_add: add });
  if (error) throw new AppError(error.message, 500, "ROOM_POOL_SYNC_FAILED");
  const result = (Array.isArray(data) ? data[0]?.sync_room_from_catalog ?? data[0] : data) as Partial<RoomSyncResult> | null;
  const summary = {
    linked: Number(result?.linked ?? 0),
    added: Number(result?.added ?? 0),
    phase: String(result?.phase ?? "WAITING"),
  };
  if (summary.linked > 0 || summary.added > 0) {
    await invalidateRoomCache(roomId, roomCode);
    revalidatePath(`/room/${roomCode}`);
    revalidatePath(`/auction/${roomCode}`);
  }
  return summary;
}

/** Push the pool to every room. Rooms that have started only get links, never new lots. */
export async function syncAllRoomsFromCatalog() {
  const admin = getSupabaseAdminClient();
  const { data: rooms, error } = await admin.from("rooms").select("id, code");
  if (error) throw new AppError(error.message, 500, "DB_QUERY_FAILED");

  let added = 0;
  let linked = 0;
  let roomsChanged = 0;
  const errors: string[] = [];
  for (const room of rooms ?? []) {
    try {
      const result = await syncRoomFromCatalog(String(room.id), String(room.code));
      added += result.added;
      linked += result.linked;
      if (result.added || result.linked) roomsChanged += 1;
    } catch (err) {
      errors.push(`${room.code}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { rooms: (rooms ?? []).length, roomsChanged, added, linked, errors };
}
