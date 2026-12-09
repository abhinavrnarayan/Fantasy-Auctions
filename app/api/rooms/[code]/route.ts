import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";

import { AppError } from "@/lib/domain/errors";
import { roomSettingsSchema } from "@/lib/domain/schemas";
import { handleRouteError } from "@/lib/server/api";
import { requireApiUser } from "@/lib/server/auth";
import { cacheDel } from "@/lib/server/redis";
import { getAuctionStateOnly, invalidateRoomCache, requireRoomMember } from "@/lib/server/room";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ code: string }> },
) {
  try {
    const { code } = await context.params;
    const authUser = await requireApiUser();
    const { room, member } = await requireRoomMember(code, authUser.id);

    if (!member.isAdmin) {
      throw new AppError("Only room admins can update room settings.", 403, "ROOM_ACCESS_DENIED");
    }

    const rawBody = await request.json();
    const input = roomSettingsSchema.parse(rawBody);
    const updatesAuctionRule =
      input.squadSize !== undefined || input.timerSeconds !== undefined;
    const auctionState = updatesAuctionRule ? await getAuctionStateOnly(room.id) : null;

    if (updatesAuctionRule && auctionState?.phase === "LIVE") {
      throw new AppError(
        "Pause the auction before changing squad size or bid timer.",
        400,
        "AUCTION_LIVE",
      );
    }

    const admin = getSupabaseAdminClient();

    if (input.squadSize !== undefined) {
      const { data: squadRows, error: squadCountError } = await admin
        .from("squad")
        .select("team_id")
        .eq("room_id", room.id);
      if (squadCountError) {
        throw new AppError(squadCountError.message, 500, "SQUAD_FETCH_FAILED");
      }
      const counts = new Map<string, number>();
      for (const row of squadRows ?? []) {
        const tid = String(row.team_id);
        counts.set(tid, (counts.get(tid) ?? 0) + 1);
      }
      const maxExisting = Math.max(0, ...counts.values());
      if (input.squadSize < maxExisting) {
        throw new AppError(
          `A team already has ${maxExisting} players. Drop players first or set a limit of at least ${maxExisting}.`,
          400,
          "SQUAD_LIMIT_EXCEEDED",
        );
      }
    }

    const roomUpdates: Record<string, string | number> = {};
    if (input.name !== undefined) {
      roomUpdates.name = input.name;
    }
    if (input.squadSize !== undefined) {
      roomUpdates.squad_size = input.squadSize;
    }
    if (input.timerSeconds !== undefined) {
      roomUpdates.timer_seconds = input.timerSeconds;
    }

    const { error: roomError } = await admin
      .from("rooms")
      .update(roomUpdates)
      .eq("id", room.id);

    if (roomError) {
      throw new AppError(roomError.message, 500, "ROOM_UPDATE_FAILED");
    }

    if (input.squadSize !== undefined) {
      const { error: teamError } = await admin
        .from("teams")
        .update({ squad_limit: input.squadSize })
        .eq("room_id", room.id);

      if (teamError) {
        throw new AppError(teamError.message, 500, "TEAM_UPDATE_FAILED");
      }
    }

    if (updatesAuctionRule && auctionState) {
      await admin
        .from("auction_state")
        .update({ version: auctionState.version + 1 })
        .eq("room_id", room.id);
    }

    await invalidateRoomCache(room.id, room.code);
    revalidatePath("/lobby");
    revalidatePath(`/room/${room.code}`);
    revalidatePath(`/auction/${room.code}`);
    revalidatePath(`/results/${room.code}`);

    return NextResponse.json({
      name: input.name ?? room.name,
      squadSize: input.squadSize ?? room.squadSize,
      timerSeconds: input.timerSeconds ?? room.timerSeconds,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ code: string }> },
) {
  try {
    const { code } = await context.params;
    const authUser = await requireApiUser();
    const { room, member } = await requireRoomMember(code, authUser.id);
    const admin = getSupabaseAdminClient();

    if (!member.isAdmin) {
      const { error: teamError } = await admin
        .from("teams")
        .update({ owner_user_id: null })
        .eq("room_id", room.id)
        .eq("owner_user_id", authUser.id);
      if (teamError) {
        throw new AppError(teamError.message, 500, "ROOM_LEAVE_FAILED");
      }

      const { error: leaveError } = await admin
        .from("room_members")
        .delete()
        .eq("room_id", room.id)
        .eq("user_id", authUser.id);
      if (leaveError) {
        throw new AppError(leaveError.message, 500, "ROOM_LEAVE_FAILED");
      }

      await Promise.all([
        invalidateRoomCache(room.id, room.code),
        cacheDel(`member:${room.code}:${authUser.id}`),
      ]);
      revalidatePath("/lobby");
      revalidatePath(`/room/${room.code}`);

      return NextResponse.json({ ok: true, mode: "left", code: room.code });
    }

    // Delete dependent child rows cleanly in reverse dependency order before deleting room.
    const childDeletes = await Promise.all([
      admin.from("auction_state").delete().eq("room_id", room.id),
      admin.from("bids").delete().eq("room_id", room.id),
      admin.from("round_interests").delete().eq("room_id", room.id),
      admin.from("match_results").delete().eq("room_id", room.id),
      admin.from("trades").delete().eq("room_id", room.id),
      admin.from("squad").delete().eq("room_id", room.id),
    ]);
    for (const res of childDeletes) {
      if (res.error) {
        throw new AppError(res.error.message, 500, "ROOM_DELETE_FAILED");
      }
    }

    const { error: playerError } = await admin.from("players").delete().eq("room_id", room.id);
    if (playerError) {
      throw new AppError(playerError.message, 500, "ROOM_DELETE_FAILED");
    }

    const { error: teamError } = await admin.from("teams").delete().eq("room_id", room.id);
    if (teamError) {
      throw new AppError(teamError.message, 500, "ROOM_DELETE_FAILED");
    }

    const { error: memberError } = await admin
      .from("room_members")
      .delete()
      .eq("room_id", room.id);
    if (memberError) {
      throw new AppError(memberError.message, 500, "ROOM_DELETE_FAILED");
    }

    const { error: roomError } = await admin.from("rooms").delete().eq("id", room.id);
    if (roomError) {
      throw new AppError(roomError.message, 500, "ROOM_DELETE_FAILED");
    }

    await Promise.all([
      invalidateRoomCache(room.id, room.code, { quiet: true }),
      cacheDel(`member:${room.code}:${authUser.id}`),
    ]);
    revalidatePath("/lobby");
    revalidatePath("/admin");

    return NextResponse.json({ ok: true, mode: "deleted", code: room.code });
  } catch (error) {
    return handleRouteError(error);
  }
}
