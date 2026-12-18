/**
 * The room's Excel file (admin), one format for every room — see lib/server/room-excel.ts.
 *   GET                     export: Unsold Players, one sheet per team, How to fill
 *   POST (file)             check: what the file would do, and every problem; nothing is saved
 *   POST ?apply=1 (file)    import: check again, then save in one transaction
 */
import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";

import { AppError } from "@/lib/domain/errors";
import { handleRouteError } from "@/lib/server/api";
import { requireApiUser } from "@/lib/server/auth";
import { notifyWorkerRoomSync } from "@/lib/server/live-worker";
import { invalidateRoomCache, requireRoomAdmin } from "@/lib/server/room";
import { applyRoomExcel, buildRoomExcel, loadExcelContext, planRoomExcel, readRoomExcel } from "@/lib/server/room-excel";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await context.params;
    const authUser = await requireApiUser();
    const { room } = await requireRoomAdmin(code, authUser.id);
    const file = buildRoomExcel(await loadExcelContext(room));
    const name = room.name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || room.code;
    return new Response(new Uint8Array(file), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${name}-teams.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request, context: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await context.params;
    const authUser = await requireApiUser();
    const { room } = await requireRoomAdmin(code, authUser.id);
    const file = (await request.formData()).get("file");
    if (!(file instanceof Blob)) throw new AppError("No file uploaded.", 400, "NO_FILE");

    const sheets = readRoomExcel(await file.arrayBuffer());
    const plan = planRoomExcel(sheets, await loadExcelContext(room));
    const apply = new URL(request.url).searchParams.get("apply") === "1";
    if (!apply) return NextResponse.json({ applied: false, ...plan });

    if (plan.errors.length) {
      throw new AppError(`The file has ${plan.errors.length} problem${plan.errors.length === 1 ? "" : "s"}. Check it again. Nothing was changed.`, 400, "IMPORT_INVALID");
    }
    const saved = await applyRoomExcel(room.id, plan);

    // Teams, purses and squads changed: the live worker and every cache must drop their copy.
    await notifyWorkerRoomSync(room.id, { force: true });
    await invalidateRoomCache(room.id, room.code, { keepWorkerSync: true });
    revalidatePath(`/room/${room.code}`);
    revalidatePath(`/auction/${room.code}`);
    revalidatePath(`/results/${room.code}`);
    revalidatePath("/lobby");

    return NextResponse.json({ applied: true, ...plan, newTeams: saved.new_teams, players: saved.players });
  } catch (error) {
    return handleRouteError(error);
  }
}
