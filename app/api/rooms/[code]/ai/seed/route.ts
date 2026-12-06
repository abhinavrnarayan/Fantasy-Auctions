import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";

import { AppError } from "@/lib/domain/errors";
import { handleRouteError } from "@/lib/server/api";
import { requireApiUser } from "@/lib/server/auth";
import { syncRoomFromCatalog } from "@/lib/server/player-pool";
import { getRoomEntities, requireRoomAdmin, invalidateRoomCache } from "@/lib/server/room";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

const DEFAULT_TEAMS = [
  { name: "Chennai Super Kings", shortCode: "CSK" },
  { name: "Mumbai Indians", shortCode: "MI" },
  { name: "Royal Challengers Bengaluru", shortCode: "RCB" },
  { name: "Kolkata Knight Riders", shortCode: "KKR" },
  { name: "Sunrisers Hyderabad", shortCode: "SRH" },
  { name: "Rajasthan Royals", shortCode: "RR" },
  { name: "Gujarat Titans", shortCode: "GT" },
  { name: "Lucknow Super Giants", shortCode: "LSG" },
  { name: "Delhi Capitals", shortCode: "DC" },
  { name: "Punjab Kings", shortCode: "PBKS" },
];

/**
 * POST /api/rooms/[code]/ai/seed
 *
 * Room admin. Adds the 10 IPL teams to a room that has none. Players come from
 * the global pool (the room got them when it was created); any pool player the
 * room is missing is added while the auction has not started.
 */
export async function POST(
  _request: Request,
  context: { params: Promise<{ code: string }> },
) {
  try {
    const { code } = await context.params;
    const authUser = await requireApiUser();
    const { room } = await requireRoomAdmin(code, authUser.id);

    const existing = await getRoomEntities(room.id, true);
    if (existing.teams.length > 0) {
      throw new AppError(
        "This room already has teams. The seed only fills a room without teams.",
        400,
        "ROOM_NOT_EMPTY",
      );
    }

    const admin = getSupabaseAdminClient();
    const { error } = await admin.from("teams").insert(
      DEFAULT_TEAMS.map((team) => ({
        room_id: room.id,
        name: team.name,
        short_code: team.shortCode,
        purse_remaining: room.purse,
        squad_limit: room.squadSize,
      })),
    );
    if (error) throw new AppError(error.message, 500, "TEAM_CREATE_FAILED");

    const pool = await syncRoomFromCatalog(room.id, room.code);
    const players = existing.players.length + pool.added;

    await invalidateRoomCache(room.id, room.code);
    revalidatePath(`/room/${room.code}`);
    revalidatePath(`/auction/${room.code}`);

    return NextResponse.json({ ok: true, teamsImported: DEFAULT_TEAMS.length, playersImported: players });
  } catch (error) {
    return handleRouteError(error);
  }
}
