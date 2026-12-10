/**
 * The browser end of the live auction socket (lib/server/live-hub.ts).
 *
 * It reconnects after errors, and moves to a new socket before the host closes
 * the old one at its time limit. While no socket is ready, send() returns null
 * and the caller uses HTTP instead.
 */
import type { LiveCommand, LiveEvent } from "@/lib/domain/realtime";

export interface LiveReply {
  /** HTTP-like status; 0 means no reply arrived, so the outcome is unknown. */
  status: number;
  body: Record<string, unknown>;
  serverMs?: number;
}

export interface LiveSocketOptions {
  url: string | (() => Promise<string> | string);
  /** Runs before every connect: refresh the sign-in cookie here. */
  beforeConnect?: () => Promise<unknown>;
  /** A socket is ready; `snapshot` is the room as the server sees it. */
  onReady: (snapshot: unknown, serverTime: number) => void;
  onEvent: (event: LiveEvent) => void;
  onOpenChange: (open: boolean) => void;
  /** Vercel closes a socket after 300 s (Hobby); move to a new one before that. Pass 0 to disable. */
  rotateMs?: number;
}

const ROTATE_MS = 270_000;
const REPLY_TIMEOUT_MS = 7_000;
const READY_TIMEOUT_MS = 10_000;
const PING_MS = 10_000;
const MAX_RETRY_MS = 15_000;

type Connection = {
  socket: WebSocket;
  pending: Map<number, (reply: LiveReply) => void>;
  lastHeard: number;
  retired: boolean;
};

export function connectLiveSocket({
  url,
  beforeConnect,
  onReady,
  onEvent,
  onOpenChange,
  rotateMs = ROTATE_MS,
}: LiveSocketOptions) {
  let active: Connection | null = null;
  let connecting: Connection | null = null;
  let closed = false;
  let opening = false;
  let failures = 0;
  let seq = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let rotateTimer: ReturnType<typeof setTimeout> | undefined;
  let pingTimer: ReturnType<typeof setInterval> | undefined;

  const failPending = (connection: Connection) => {
    for (const settle of [...connection.pending.values()]) {
      settle({
        status: 0,
        body: { error: "The connection dropped. Check the price before you try again." },
      });
    }
  };

  // Close a replaced socket once its replies have arrived.
  const retire = (connection: Connection) => {
    connection.retired = true;
    if (connection.pending.size === 0) connection.socket.close(1000);
    else setTimeout(() => connection.socket.close(1000), REPLY_TIMEOUT_MS);
  };

  const retryLater = () => {
    if (closed) return;
    clearTimeout(retryTimer);
    const wait = Math.min(MAX_RETRY_MS, 500 * 2 ** failures);
    failures += 1;
    retryTimer = setTimeout(() => void open(), wait);
  };

  async function open() {
    if (closed || opening || connecting) return;
    opening = true;
    let targetUrl: string;
    try {
      await beforeConnect?.();
      targetUrl = typeof url === "function" ? await url() : url;
    } catch {
      opening = false;
      if (!closed) retryLater();
      return;
    }
    opening = false;
    if (closed) return;

    const connection: Connection = {
      socket: new WebSocket(targetUrl),
      pending: new Map(),
      lastHeard: Date.now(),
      retired: false,
    };
    connecting = connection;
    const readyTimer = setTimeout(() => connection.socket.close(), READY_TIMEOUT_MS);

    connection.socket.onmessage = (raw) => {
      connection.lastHeard = Date.now();
      const message = JSON.parse(String(raw.data));
      if (message.t === "ready") {
        clearTimeout(readyTimer);
        const previous = active;
        active = connection;
        connecting = null;
        failures = 0;
        onReady(message.snapshot, message.serverTime);
        if (previous) retire(previous);
        else onOpenChange(true);
        clearTimeout(rotateTimer);
        if (rotateMs > 0) {
          rotateTimer = setTimeout(() => void open(), rotateMs);
        }
      } else if (message.t === "ack") {
        connection.pending.get(message.seq)?.(message);
        if (connection.retired && connection.pending.size === 0) connection.socket.close(1000);
      } else if (message.t === "event") {
        onEvent(message.event);
      }
    };

    connection.socket.onclose = () => {
      clearTimeout(readyTimer);
      failPending(connection);
      if (connection === connecting) {
        connecting = null;
        retryLater();
      } else if (connection === active) {
        active = null;
        onOpenChange(false);
        retryLater();
      }
    };
  }

  // A silent network drop does not close a socket by itself.
  pingTimer = setInterval(() => {
    if (!active || active.socket.readyState !== WebSocket.OPEN) return;
    if (Date.now() - active.lastHeard > PING_MS * 2.2) active.socket.close();
    else active.socket.send(JSON.stringify({ t: "ping" }));
  }, PING_MS);

  void open();

  return {
    /** Returns null when no socket is ready: use HTTP. */
    send(command: LiveCommand, body?: unknown): Promise<LiveReply> | null {
      const connection = active;
      if (!connection || connection.socket.readyState !== WebSocket.OPEN) return null;
      seq += 1;
      const id = seq;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          settle({
            status: 0,
            body: { error: "No answer from the server. Check the price before you try again." },
          });
          // Recycle a stalled/half-open mobile socket instead of leaving it wedged.
          if (connection === active) {
            try {
              connection.socket.close();
            } catch {
              // ignore close errors
            }
          }
        }, REPLY_TIMEOUT_MS);
        const settle = (reply: LiveReply) => {
          clearTimeout(timer);
          connection.pending.delete(id);
          resolve(reply);
        };
        connection.pending.set(id, settle);
        connection.socket.send(JSON.stringify({ t: command, seq: id, body }));
      });
    },
    close() {
      closed = true;
      clearTimeout(retryTimer);
      clearTimeout(rotateTimer);
      clearInterval(pingTimer);
      for (const connection of [active, connecting]) {
        if (!connection) continue;
        connection.socket.close(1000);
        failPending(connection);
      }
      if (active) onOpenChange(false);
      active = null;
      connecting = null;
    },
  };
}

export type LiveSocket = ReturnType<typeof connectLiveSocket>;
