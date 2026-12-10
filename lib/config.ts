const liveSocketUrlRaw = (process.env.NEXT_PUBLIC_LIVE_SOCKET_URL ?? "").trim().replace(/\/+$/, "");

export const appConfig = {
  appUrl: process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
  /** Safe in the browser (sb_publishable_... or legacy anon JWT). */
  supabasePublishableKey:
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    "",
  /** Server only (sb_secret_... or legacy service_role JWT). Bypasses Row Level Security. */
  supabaseSecretKey:
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    "",
  /** Live auction over a WebSocket (Vercel /live or Cloudflare Worker DO). */
  liveSocket: process.env.NEXT_PUBLIC_AUCTION_LIVE_SOCKET === "1" || Boolean(liveSocketUrlRaw),
  /** Optional external Cloudflare Worker base URL for Durable Object /live WebSockets. */
  liveSocketUrl: liveSocketUrlRaw,
};

// A secret key in a NEXT_PUBLIC_ variable is shipped to every browser. Throwing
// at import time makes `next build` fail before that can happen.
function getJwtRole(key: string): string | null {
  try {
    const payload = key.split(".")[1]?.replace(/-/g, "+").replace(/_/g, "/");
    if (!payload) return null;
    return (JSON.parse(atob(payload)) as { role?: string }).role ?? null;
  } catch {
    return null;
  }
}

function isSecretKey(key: string) {
  if (key.startsWith("sb_secret_")) return true;
  return getJwtRole(key) === "service_role";
}

if (isSecretKey(appConfig.supabasePublishableKey)) {
  throw new Error(
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY holds a SECRET key, which would be sent to browsers. " +
      "Put the sb_publishable_ key there, and rotate the exposed secret key in Supabase.",
  );
}

export const hasBrowserSupabaseEnv = Boolean(
  appConfig.supabaseUrl && appConfig.supabasePublishableKey,
);

// With a publishable/anon key here every query returns zero rows and no error.
const secretKeyIsPublishable =
  appConfig.supabaseSecretKey.startsWith("sb_publishable_") ||
  getJwtRole(appConfig.supabaseSecretKey) === "anon";

export const hasSecretKeyEnv =
  hasBrowserSupabaseEnv && Boolean(appConfig.supabaseSecretKey) && !secretKeyIsPublishable;

export function assertBrowserSupabaseEnv() {
  if (!hasBrowserSupabaseEnv) {
    throw new Error(
      "Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (see .env.example).",
    );
  }
}

export function assertSecretKeyEnv() {
  if (secretKeyIsPublishable) {
    throw new Error(
      "SUPABASE_SECRET_KEY holds a publishable key. Copy the sb_secret_ key from Project Settings → API Keys.",
    );
  }
  if (!hasSecretKeyEnv) {
    throw new Error("Set SUPABASE_SECRET_KEY, the sb_secret_ key (see .env.example).");
  }
}
