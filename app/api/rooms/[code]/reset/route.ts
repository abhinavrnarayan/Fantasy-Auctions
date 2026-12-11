import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";

import { AppError } from "@/lib/domain/errors";
import { handleRouteError } from "@/lib/server/api";
import { requireApiUserId } from "@/lib/server/auth";
import { notifyWorkerRoomSync } from "@/lib/server/live-worker";
import { invalidateRoomCache, requireRoomAdmin } from "@/lib/server/room";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

export async function POST(
  _request: Request,
  context: { params: Promise<{ code: string }> },
) {
  try {
    const { code } = await context.params;
    const userId = await requireApiUserId();
    const { room } = await requireRoomAdmin(code, userId);
    const admin = getSupabaseAdminClient();

    const { data: stateRow, error: stateFetchError } = await admin
      .from("auction_state")
      .select("version")
      .eq("room_id", room.id)
      .maybeSingle();

    if (stateFetchError) {
      throw new AppError(stateFetchError.message, 500, "AUCTION_FETCH_FAILED");
    }

    const nextVersion = Number(stateRow?.version ?? 1) + 1;

    // Reset auction_state first so current_player_id does not block player deletion.
    const { error: stateResetError } = await admin
      .from("auction_state")
      .upsert(
        {
          room_id: room.id,
          phase: "WAITING",
          current_round: 1,
          current_player_id: null,
          current_bid: null,
          current_team_id: null,
          expires_at: null,
          paused_remaining_ms: null,
          skip_vote_team_ids: [],
          version: nextVersion,
          last_event: "ROOM_RESET",
        },
        { onConflict: "room_id" },
      );

    if (stateResetError) {
      throw new AppError(stateResetError.message, 500, "AUCTION_RESET_FAILED");
    }

    const cleanupSteps: Array<{ table: string; code: string }> = [
      { table: "bids", code: "BIDS_RESET_FAILED" },
      { table: "squad", code: "SQUAD_RESET_FAILED" },
      { table: "round_interests", code: "ROUND_INTEREST_RESET_FAILED" },
      { table: "trades", code: "TRADES_RESET_FAILED" },
      { table: "players", code: "PLAYERS_RESET_FAILED" },
    ];

    for (const step of cleanupSteps) {
      const { error } = await admin.from(step.table).delete().eq("room_id", room.id);
      if (error) {
        throw new AppError(error.message, 500, step.code);
      }
    }

    // Keep member-created teams intact and restore each team's full starting purse.
    const { error: teamResetError } = await admin
      .from("teams")
      .update({
        purse_remaining: room.purse,
        squad_limit: room.squadSize,
      })
      .eq("room_id", room.id);

    if (teamResetError) {
      throw new AppError(teamResetError.message, 500, "TEAM_RESET_FAILED");
    }

    await notifyWorkerRoomSync(room.id, { force: true });
    await invalidateRoomCache(room.id, room.code, { keepWorkerSync: true });
    revalidatePath(`/room/${room.code}`);
    revalidatePath(`/auction/${room.code}`);
    revalidatePath(`/results/${room.code}`);

    return NextResponse.json({ ok: true, phase: "WAITING", version: nextVersion });
  } catch (error) {
    return handleRouteError(error);
  }
}
