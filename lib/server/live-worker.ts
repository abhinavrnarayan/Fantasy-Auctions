import { AppError } from "@/lib/domain/errors";
import type { LiveCommand } from "@/lib/domain/realtime";
import type { AuctionLiveSnapshot } from "@/lib/server/auction-live";

export interface WorkerTokenClaims {
  userId: string;
  roomId: string;
  roomCode: string;
  isAdmin: boolean;
  exp: number;
}

function getWorkerHttpBase(): string {
  const raw = (process.env.LIVE_WORKER_URL || process.env.NEXT_PUBLIC_LIVE_SOCKET_URL || "")
    .trim()
    .replace(/\/+$/, "");
  if (!raw) return "";
  return raw.replace(/^ws(s?):\/\//i, "http$1://");
}

export function getWorkerWsBase(): string {
  const raw = (process.env.NEXT_PUBLIC_LIVE_SOCKET_URL || process.env.LIVE_WORKER_URL || "")
    .trim()
    .replace(/\/+$/, "");
  if (!raw) return "";
  return raw.replace(/^http(s?):\/\//i, "ws$1://");
}

function getWorkerSecret(): string {
  return (process.env.LIVE_WORKER_SECRET ?? "").trim();
}

export function isLiveWorkerEnabled(): boolean {
  return Boolean(getWorkerHttpBase() && getWorkerSecret());
}

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function importHmacKey(secret: string) {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signLiveWorkerToken(claims: WorkerTokenClaims): Promise<string> {
  const secret = getWorkerSecret();
  if (!secret) {
    throw new AppError("LIVE_WORKER_SECRET is not configured.", 500, "FEATURE_DISABLED");
  }
  const payload = toBase64Url(new TextEncoder().encode(JSON.stringify(claims)));
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return `${payload}.${toBase64Url(new Uint8Array(signature))}`;
}

export function verifyLiveWorkerBearer(request: Request): boolean {
  const secret = getWorkerSecret();
  if (!secret) return false;
  const auth = request.headers.get("authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return false;
  const supplied = auth.slice("Bearer ".length).trim();
  if (supplied.length !== secret.length) return false;
  let diff = 0;
  for (let i = 0; i < secret.length; i += 1) {
    diff |= supplied.charCodeAt(i) ^ secret.charCodeAt(i);
  }
  return diff === 0;
}

export async function forwardCommandToWorker<T>(
  roomId: string,
  payload: {
    command: LiveCommand;
    userId: string;
    isAdmin: boolean;
    body?: unknown;
  },
): Promise<T> {
  const base = getWorkerHttpBase();
  const secret = getWorkerSecret();
  if (!base || !secret) {
    throw new AppError("Live worker is not configured.", 500, "FEATURE_DISABLED");
  }

  const response = await fetch(`${base}/internal/rooms/${roomId}/command`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${secret}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });

  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new AppError(
      typeof data.error === "string" ? data.error : "Worker command failed.",
      response.status,
      typeof data.code === "string" ? data.code : "WORKER_ERROR",
    );
  }
  return data as T;
}

export async function fetchSnapshotFromWorker(
  roomId: string,
): Promise<AuctionLiveSnapshot | null> {
  const base = getWorkerHttpBase();
  const secret = getWorkerSecret();
  if (!base || !secret) return null;

  try {
    const response = await fetch(`${base}/internal/rooms/${roomId}/snapshot`, {
      headers: { Authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as { snapshot?: AuctionLiveSnapshot | null };
    return data.snapshot ?? null;
  } catch (error) {
    console.warn("[live-worker] snapshot failed:", error instanceof Error ? error.message : error);
    return null;
  }
}

export async function notifyWorkerRoomSync(
  roomId: string,
  options?: { force?: boolean },
): Promise<void> {
  const base = getWorkerHttpBase();
  const secret = getWorkerSecret();
  if (!base || !secret) return;

  try {
    const query = options?.force ? "?force=1" : "";
    await fetch(`${base}/internal/rooms/${roomId}/sync${query}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(1_500),
    });
  } catch (error) {
    console.warn("[live-worker] sync ping failed:", error instanceof Error ? error.message : error);
  }
}
