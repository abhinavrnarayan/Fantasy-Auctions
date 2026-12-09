import { waitUntil } from "@vercel/functions";
import { NextResponse } from "next/server";

import { bidSchema } from "@/lib/domain/schemas";
import { readJson, handleRouteError } from "@/lib/server/api";
import { placeBid, type BidResult } from "@/lib/server/auction-commands";
import { requireApiUserId } from "@/lib/server/auth";
import { recordBidTiming } from "@/lib/server/bid-timing-stats";

function respond(
  body: BidResult,
  code: string,
  startedAt: number,
  marks: Array<{ step: string; ms: number }>,
) {
  const totalMs = Date.now() - startedAt;
  const roomCode = code.toUpperCase();
  recordBidTiming({ totalMs, steps: marks, roomCode, outcome: "ok" });
  // Log only slow bids in production; every bid while developing.
  if (totalMs > 1000 || process.env.NODE_ENV !== "production") {
    console.info("[auction-bid-timing]", JSON.stringify({ roomCode, totalMs, steps: marks }));
  }
  return NextResponse.json(body, { headers: { "x-auction-bid-ms": String(totalMs) } });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ code: string }> },
) {
  const startedAt = Date.now();
  const marks: Array<{ step: string; ms: number }> = [];
  const mark = (step: string) => {
    marks.push({ step, ms: Date.now() - startedAt });
  };
  let roomCode = "(unknown)";
  try {
    const { code } = await context.params;
    roomCode = code.toUpperCase();
    mark("params");
    const userId = await requireApiUserId();
    mark("requireApiUser");
    const input = await readJson(request, bidSchema);
    mark("readJson");
    const { body, settled } = await placeBid({ code, userId, input, mark });
    waitUntil(settled.catch(() => {}));

    return respond(body, code, startedAt, marks);
  } catch (error) {
    console.error("[auction-bid-error-timing]", JSON.stringify({
      totalMs: Date.now() - startedAt,
      steps: marks,
      message: error instanceof Error ? error.message : String(error),
    }));
    recordBidTiming({ totalMs: Date.now() - startedAt, steps: marks, roomCode, outcome: "error" });
    return handleRouteError(error);
  }
}
