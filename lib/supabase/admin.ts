import { createClient } from "@supabase/supabase-js";

import { appConfig, assertSecretKeyEnv } from "@/lib/config";
import { fetchWithReadLimit } from "@/lib/supabase/read-limit";
import dns from "node:dns";

dns.setDefaultResultOrder("ipv4first");

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySupabaseClient = ReturnType<typeof createClient<any>>;
let adminClient: AnySupabaseClient | null = null;

export function getSupabaseAdminClient() {
  assertSecretKeyEnv();

  if (!adminClient) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    adminClient = createClient<any>(
      appConfig.supabaseUrl,
      appConfig.supabaseSecretKey,
      {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
        },
        global: { fetch: fetchWithReadLimit },
      },
    );
  }

  return adminClient!;
}
