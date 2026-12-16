import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";

import { appConfig, hasBrowserSupabaseEnv } from "@/lib/config";

export async function updateSession(request: NextRequest) {
  if (!hasBrowserSupabaseEnv) {
    return NextResponse.next({
      request,
    });
  }

  // Skip the Supabase Auth round-trip when there is no session cookie at all.
  const hasAuthCookie = request.cookies
    .getAll()
    .some(({ name }) => name.startsWith("sb-") && name.includes("-auth-token"));
  if (!hasAuthCookie) {
    return NextResponse.next({ request });
  }

  let supabaseResponse = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  const supabase = createServerClient(
    appConfig.supabaseUrl,
    appConfig.supabasePublishableKey,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          supabaseResponse = NextResponse.next({
            request,
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  try {
    await Promise.race([
      supabase.auth.getClaims(),
      new Promise((resolve) => setTimeout(resolve, 2_500)),
    ]);
  } catch {
    // Allow page requests to proceed instead of stalling until Vercel's 25s limit on Auth 504s.
  }

  return supabaseResponse;
}
