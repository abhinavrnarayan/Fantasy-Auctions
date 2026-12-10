"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

import { getRoomChannelName, ROOM_EVENTS } from "@/lib/domain/realtime";
import { hasBrowserSupabaseEnv } from "@/lib/config";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

/**
 * Keeps the server-rendered room page synchronized across all connected members
 * without requiring manual reloads when someone joins, proposes/accepts/rejects
 * trades, updates team details/acronyms, or starts/updates the auction.
 */
export function RoomLiveSync({
  roomId,
  roomCode,
}: {
  roomId: string;
  roomCode: string;
}) {
  const router = useRouter();
  const timerRef = useRef<number | null>(null);
  const lastRefreshAtRef = useRef(0);

  useEffect(() => {
    const triggerRefresh = () => {
      if (document.hidden) return;
      const now = Date.now();
      if (now - lastRefreshAtRef.current < 350 && timerRef.current !== null) {
        return;
      }
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        lastRefreshAtRef.current = Date.now();
        router.refresh();
      }, 180);
    };

    const onFocusOrVisible = () => {
      if (!document.hidden && Date.now() - lastRefreshAtRef.current > 2_000) {
        triggerRefresh();
      }
    };

    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);

    let pollId: number | null = window.setInterval(() => {
      if (!document.hidden && Date.now() - lastRefreshAtRef.current > 15_000) {
        triggerRefresh();
      }
    }, 15_000);

    if (!hasBrowserSupabaseEnv) {
      return () => {
        window.removeEventListener("focus", onFocusOrVisible);
        document.removeEventListener("visibilitychange", onFocusOrVisible);
        if (pollId !== null) window.clearInterval(pollId);
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      };
    }

    const supabase = getSupabaseBrowserClient();
    const channel = supabase
      .channel(getRoomChannelName(roomCode), {
        config: {
          broadcast: { self: false },
        },
      })
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "room_members", filter: `room_id=eq.${roomId}` },
        triggerRefresh,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "teams", filter: `room_id=eq.${roomId}` },
        triggerRefresh,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "players", filter: `room_id=eq.${roomId}` },
        triggerRefresh,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "squad", filter: `room_id=eq.${roomId}` },
        triggerRefresh,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "trades", filter: `room_id=eq.${roomId}` },
        triggerRefresh,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "auction_state", filter: `room_id=eq.${roomId}` },
        triggerRefresh,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "rooms", filter: `id=eq.${roomId}` },
        triggerRefresh,
      )
      .on("broadcast", { event: "ROOM_PAGE_REFRESH" }, triggerRefresh)
      .on("broadcast", { event: "REFRESH_ROOM" }, triggerRefresh)
      .on("broadcast", { event: "TRADES_CHANGED" }, triggerRefresh)
      .on("broadcast", { event: "AUCTION_ADVANCED" }, triggerRefresh)
      .on("broadcast", { event: ROOM_EVENTS.auctionStarted }, triggerRefresh)
      .on("broadcast", { event: ROOM_EVENTS.auctionPaused }, triggerRefresh)
      .on("broadcast", { event: ROOM_EVENTS.auctionResumed }, triggerRefresh)
      .on("broadcast", { event: ROOM_EVENTS.roundChanged }, triggerRefresh)
      .on("broadcast", { event: ROOM_EVENTS.tradeExecuted }, triggerRefresh)
      .subscribe();

    return () => {
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
      if (pollId !== null) {
        window.clearInterval(pollId);
        pollId = null;
      }
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      void supabase.removeChannel(channel);
    };
  }, [roomCode, roomId, router]);

  return null;
}
