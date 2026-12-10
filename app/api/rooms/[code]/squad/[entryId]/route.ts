import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";

import { AppError } from "@/lib/domain/errors";
import { handleRouteError } from "@/lib/server/api";
import { requireApiUser } from "@/lib/server/auth";
import { getAuctionStateOnly, invalidateRoomCache, requireRoomMember } from "@/lib/server/room";
import { flushRedisAuctionToDb } from "@/lib/server/redis-auction";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ code: string; entryId: string }> },
) {
  try {
    const { code, entryId } = await context.params;
    const authUser = await requireApiUser();
    const { room, member } = await requireRoomMember(code, authUser.id);
    const admin = getSupabaseAdminClient();

    // Fetch the squad entry
    const { data: entry, error: fetchError } = await admin
      .from("squad")
      .select("id, team_id, player_id, purchase_price")
      .eq("id", entryId)
      .eq("room_id", room.id)
      .maybeSingle();

    if (fetchError) throw new AppError(fetchError.message, 500, "SQUAD_FETCH_FAILED");
    if (!entry) throw new AppError("Squad entry not found.", 404, "NOT_FOUND");

    // Only admin or the team owner can release
    if (!member.isAdmin) {
      const { data: teamRow, error: ownerFetchError } = await admin
        .from("teams")
        .select("owner_user_id")
        .eq("id", entry.team_id)
        .eq("room_id", room.id)
        .maybeSingle();

      if (ownerFetchError) {
        throw new AppError(ownerFetchError.message, 500, "TEAM_FETCH_FAILED");
      }
      if (!teamRow || (teamRow.owner_user_id as string | null) !== authUser.id) {
        throw new AppError("Only the team owner or admin can release a player.", 403, "FORBIDDEN");
      }
    }

    const purchasePrice = Number(entry.purchase_price ?? 0);

    // Remove from squad first
    const { error: deleteError } = await admin
      .from("squad")
      .delete()
      .eq("id", entryId)
      .eq("room_id", room.id);

    if (deleteError) throw new AppError(deleteError.message, 500, "SQUAD_DELETE_FAILED");

    // Restore purse
    const { data: teamRow, error: teamFetchError } = await admin
      .from("teams")
      .select("purse_remaining")
      .eq("id", entry.team_id)
      .eq("room_id", room.id)
      .maybeSingle();

    if (teamFetchError) {
      throw new AppError(teamFetchError.message, 500, "TEAM_FETCH_FAILED");
    }

    if (teamRow) {
      const { error: teamUpdateError } = await admin
        .from("teams")
        .update({ purse_remaining: Number(teamRow.purse_remaining) + purchasePrice })
        .eq("id", entry.team_id)
        .eq("room_id", room.id);

      if (teamUpdateError) {
        throw new AppError(teamUpdateError.message, 500, "TEAM_UPDATE_FAILED");
      }
    }

    // Reset player to AVAILABLE
    const { error: playerUpdateError } = await admin
      .from("players")
      .update({ status: "AVAILABLE", current_team_id: null, sold_price: null })
      .eq("id", entry.player_id)
      .eq("room_id", room.id);

    if (playerUpdateError) {
      throw new AppError(playerUpdateError.message, 500, "PLAYER_UPDATE_FAILED");
    }

    // Flush any live Redis bids before bumping auction_state version and clearing Redis keys
    await flushRedisAuctionToDb(room.id);

    // Bump auction_state version so polling & realtime screens immediately sync updated squads/purses
    const auctionState = await getAuctionStateOnly(room.id);
    if (auctionState) {
      await admin
        .from("auction_state")
        .update({
          version: auctionState.version + 1,
          last_event: "PLAYER_DROPPED",
        })
        .eq("room_id", room.id);
    }

    await invalidateRoomCache(room.id, room.code);
    revalidatePath(`/room/${room.code}`);
    revalidatePath(`/auction/${room.code}`);
    revalidatePath(`/results/${room.code}`);

    return NextResponse.json({
      ok: true,
      entryId: String(entry.id),
      teamId: String(entry.team_id),
      playerId: String(entry.player_id),
      refund: purchasePrice,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
