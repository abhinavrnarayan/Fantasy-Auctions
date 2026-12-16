import dns from "node:dns";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { cookies } from "next/headers";

import { appConfig, assertBrowserSupabaseEnv } from "@/lib/config";
import { fetchWithReadLimit } from "@/lib/supabase/read-limit";

dns.setDefaultResultOrder("ipv4first");

/**
 * For the WebSocket upgrade, whose response cannot set cookies. This client must
 * never refresh the session: a refresh uses up the browser's refresh token, and
 * Supabase can then end the whole session. An expired session reads as signed
 * out; the browser refreshes it and connects again.
 */
export async function createSupabaseReadOnlyAuthClient() {
  assertBrowserSupabaseEnv();

  const cookieStore = await cookies();

  return createServerClient<any>(appConfig.supabaseUrl, appConfig.supabasePublishableKey, {
    cookies: { getAll: () => cookieStore.getAll(), setAll: () => {} },
    global: {
      fetch: (input: RequestInfo | URL, init?: RequestInit) =>
        String(input instanceof Request ? input.url : input).includes("/auth/v1/token")
          ? Promise.resolve(Response.json({ error: "refresh_disabled" }, { status: 400 }))
          : fetchWithReadLimit(input, init),
    },
  });
}

export async function createSupabaseServerClient() {
  assertBrowserSupabaseEnv();

  const cookieStore = await cookies();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return createServerClient<any>(appConfig.supabaseUrl, appConfig.supabasePublishableKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => {
            cookieStore.set(name, value, options);
          });
        } catch {
          // Server Components cannot always write cookies, which is fine here.
        }
      },
    },
    global: { fetch: fetchWithReadLimit },
  });
}
