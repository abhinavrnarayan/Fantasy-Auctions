import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { z } from "zod";

import { AppError } from "@/lib/domain/errors";
import { teamPurseSchema, teamRenameSchema, teamShortCodeSchema } from "@/lib/domain/schemas";
import { handleRouteError } from "@/lib/server/api";
import { requireApiUser } from "@/lib/server/auth";
import { getAuctionStateOnly, getRoomEntities, requireRoomMember, invalidateRoomCache } from "@/lib/server/room";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

const teamUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    shortCode: z.string().trim().min(2).max(6).optional(),
    purseRemaining: z.coerce.number().int().nonnegative().max(5_000_000_000).optional(),
  })
  .refine(
    (value) =>
      value.name !== undefined ||
      value.shortCode !== undefined ||
      value.purseRemaining !== undefined,
    {
      message: "Provide a team name, acronym, or purse value to update.",
    },
  );

export async function PATCH(
  request: Request,
  context: { params: Promise<{ code: string; teamId: string }> },
) {
  try {
    const { code, teamId } = await context.params;
    const authUser = await requireApiUser();
    const { room, member } = await requireRoomMember(code, authUser.id);
    const rawBody = await request.json();
    const input = teamUpdateSchema.parse(rawBody);
    const admin = getSupabaseAdminClient();

    const auctionState = await getAuctionStateOnly(room.id);

    // Block team identity/purse edits during live auction
    if (auctionState && auctionState.phase === "LIVE") {
      throw new AppError(
        "Team names, acronyms, and purses cannot be changed while the auction is live. Pause first.",
        400,
        "AUCTION_LIVE",
      );
    }

    const { teams } = await getRoomEntities(room.id);
    const team = teams.find((t) => t.id === teamId);

    if (!team) {
      throw new AppError("Team not found.", 404, "TEAM_NOT_FOUND");
    }

    // Only the team owner or admin can rename
    if (!member.isAdmin && team.ownerUserId !== authUser.id) {
      throw new AppError("You can only rename your own team.", 403, "TEAM_ACCESS_DENIED");
    }

    if (input.purseRemaining !== undefined && !member.isAdmin) {
      throw new AppError("Only admins can manually change team purse values.", 403, "TEAM_ACCESS_DENIED");
    }

    const updates: Record<string, unknown> = {};

    if (input.name !== undefined) {
      const parsedName = teamRenameSchema.parse({ name: input.name });
      if (teams.some((t) => t.id !== teamId && t.name.toLowerCase() === parsedName.name.toLowerCase())) {
        throw new AppError("That team name is already taken.", 400, "NAME_TAKEN");
      }
      updates.name = parsedName.name;
    }

    if (input.shortCode !== undefined) {
      const parsedShortCode = teamShortCodeSchema.parse({ shortCode: input.shortCode });
      if (teams.some((t) => t.id !== teamId && t.shortCode.toUpperCase() === parsedShortCode.shortCode)) {
        throw new AppError("That acronym is already taken. Choose another.", 400, "SHORT_CODE_TAKEN");
      }
      updates.short_code = parsedShortCode.shortCode;
    }

    if (input.purseRemaining !== undefined) {
      const parsedPurse = teamPurseSchema.parse({ purseRemaining: input.purseRemaining });
      updates.purse_remaining = parsedPurse.purseRemaining;
    }

    const { error } = await admin
      .from("teams")
      .update(updates)
      .eq("id", teamId)
      .eq("room_id", room.id);

    if (error) {
      throw new AppError(error.message, 500, "TEAM_UPDATE_FAILED");
    }

    await invalidateRoomCache(room.id, room.code);
    revalidatePath(`/auction/${room.code}`);
    revalidatePath(`/room/${room.code}`);
    revalidatePath(`/results/${room.code}`);

    return NextResponse.json({
      name: updates.name ?? team.name,
      shortCode: updates.short_code ?? team.shortCode,
      purseRemaining: updates.purse_remaining ?? team.purseRemaining,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
