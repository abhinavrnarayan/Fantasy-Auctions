/**
 * GET /api/rooms/[code]/auction-sheet — the room's player names, IDs and team
 * members as Excel, for every member. Read only; the admin imports with /excel.
 */
import { buildAuctionSheet, type SheetLot } from "@/lib/server/auction-sheet";
import { AppError } from "@/lib/domain/errors";
import { handleRouteError } from "@/lib/server/api";
import { requireApiUser } from "@/lib/server/auth";
import { listCatalog } from "@/lib/server/player-pool";
import { requireRoomMember } from "@/lib/server/room";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await context.params;
    const authUser = await requireApiUser();
    const { room } = await requireRoomMember(code, authUser.id);

    const admin = getSupabaseAdminClient();
    const [lots, teams, catalog] = await Promise.all([
      admin
        .from("players")
        .select("name, catalog_player_id, status, current_team_id, sold_price")
        .eq("room_id", room.id)
        .order("order_index"),
      admin.from("teams").select("id, name, short_code").eq("room_id", room.id).order("created_at"),
      listCatalog(),
    ]);
    if (lots.error || teams.error) {
      throw new AppError((lots.error ?? teams.error)!.message, 500, "DB_QUERY_FAILED");
    }

    const file = buildAuctionSheet(
      (lots.data ?? []) as SheetLot[],
      teams.data ?? [],
      new Map(catalog.map((p) => [p.id, p.uid])),
    );
    const name = room.name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || room.code;
    return new Response(new Uint8Array(file), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${name}-players.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
