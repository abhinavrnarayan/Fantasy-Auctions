/**
 * A time limit for Supabase reads.
 *
 * Without it, a page waits as long as Supabase does: on 15 December 2026 a stalled
 * project made pages hang for about 150 s before Supabase answered "upstream request
 * timeout". With the limit the read fails after READ_LIMIT_MS and the user sees "the
 * server is busy" at once.
 *
 * Only reads (GET/HEAD) and sign-in calls get the limit. A write that is cut off may
 * still have happened, which would leave its outcome unknown; writes, RPCs (bids,
 * sales), uploads and the long admin jobs keep Supabase's own time.
 */
export const READ_LIMIT_MS = 10_000;

export function fetchWithReadLimit(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input);
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const limited = method === "GET" || method === "HEAD" || url.includes("/auth/v1/");
  if (!limited) return fetch(input, init);
  const timeout = AbortSignal.timeout(READ_LIMIT_MS);
  return fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
}

/** True for an error that says Supabase did not answer in time (our limit or its gateway's). */
export function isSupabaseTimeout(message: string | null | undefined) {
  return /aborted due to timeout|TimeoutError|upstream request timeout/i.test(message ?? "");
}
