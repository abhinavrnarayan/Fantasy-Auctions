import { isAuthRetryableFetchError, type User } from "@supabase/supabase-js";
import { redirect } from "next/navigation";
import { cache } from "react";

import { hasBrowserSupabaseEnv, hasSecretKeyEnv } from "@/lib/config";
import { AppError } from "@/lib/domain/errors";
import type { UserProfile } from "@/lib/domain/types";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { isMissingSupabaseTableError } from "@/lib/supabase/schema";
import {
  createSupabaseReadOnlyAuthClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

function mapAuthUser(user: User): UserProfile {
  return {
    id: user.id,
    email: user.email ?? null,
    displayName:
      user.user_metadata.full_name ??
      user.user_metadata.name ??
      user.user_metadata.user_name ??
      null,
    avatarUrl: user.user_metadata.avatar_url ?? null,
  };
}

export async function syncUserProfileFromAuthUser(user: User) {
  if (!hasSecretKeyEnv) {
    return mapAuthUser(user);
  }

  const admin = getSupabaseAdminClient();
  const authEmail = user.email ?? null;
  const authDisplayName =
    user.user_metadata.full_name ??
    user.user_metadata.name ??
    user.user_metadata.user_name ??
    null;
  const authAvatarUrl = user.user_metadata.avatar_url ?? null;

  const { data: existing, error: fetchError } = await admin
    .from("users")
    .select("id, email, display_name, avatar_url")
    .eq("id", user.id)
    .maybeSingle();

  if (fetchError) {
    if (isMissingSupabaseTableError(fetchError.message)) {
      return mapAuthUser(user);
    }

    throw new AppError(fetchError.message, 500, "USER_FETCH_FAILED");
  }

  if (!existing) {
    const profile = {
      id: user.id,
      email: authEmail,
      display_name: authDisplayName,
      avatar_url: authAvatarUrl,
    };

    const { error } = await admin
      .from("users")
      .upsert(profile, { onConflict: "id", ignoreDuplicates: true });

    if (error) {
      if (isMissingSupabaseTableError(error.message)) {
        return mapAuthUser(user);
      }

      throw new AppError(error.message, 500, "USER_SYNC_FAILED");
    }

    return {
      id: profile.id,
      email: profile.email,
      displayName: profile.display_name,
      avatarUrl: profile.avatar_url,
    } satisfies UserProfile;
  }

  // Never overwrite a user's stored avatar_url (e.g. uploaded data:image/... avatars)
  // or display_name when Auth metadata only has null / OAuth defaults.
  const updates: {
    email?: string | null;
    display_name?: string | null;
    avatar_url?: string | null;
  } = {};

  if (authEmail && existing.email !== authEmail) {
    updates.email = authEmail;
  }
  if (!existing.display_name && authDisplayName) {
    updates.display_name = authDisplayName;
  }
  if (!existing.avatar_url && authAvatarUrl) {
    updates.avatar_url = authAvatarUrl;
  }

  if (Object.keys(updates).length > 0) {
    const { error } = await admin.from("users").update(updates).eq("id", user.id);
    if (error) {
      throw new AppError(error.message, 500, "USER_SYNC_FAILED");
    }
  }

  return {
    id: existing.id,
    email: updates.email !== undefined ? updates.email : existing.email,
    displayName:
      updates.display_name !== undefined ? updates.display_name : existing.display_name,
    avatarUrl: updates.avatar_url !== undefined ? updates.avatar_url : existing.avatar_url,
  } satisfies UserProfile;
}

/**
 * Supabase Auth did not answer (our read limit, or its 502/503/504). That is not "signed
 * out": sending the user to the login page would be wrong. Say the server is busy.
 */
function throwIfAuthDown(error: unknown) {
  if (error && isAuthRetryableFetchError(error)) {
    throw new AppError("The server is busy. Try again in a moment.", 503, "SERVER_BUSY");
  }
}

// cache(): the layout and the page both ask within one render; do the work once.
export const getSessionUser = cache(loadSessionUser);

const AUTH_TIMEOUT_MS = 3_500;
const AUTH_TIMED_OUT = "Auth lookup timed out.";

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(AUTH_TIMED_OUT)), ms),
    ),
  ]);
}

async function loadSessionUser() {
  if (!hasBrowserSupabaseEnv) {
    return null;
  }

  const supabase = await createSupabaseServerClient();
  let userId: string | null = null;
  let claimsEmail: string | null = null;
  let claimsMeta: Record<string, unknown> = {};
  let resolvedUser: User | null = null;

  try {
    const { data, error } = await withTimeout(supabase.auth.getClaims(), AUTH_TIMEOUT_MS);
    if (error) {
      throw error;
    }
    const claims = data?.claims as Record<string, unknown> | undefined;
    userId = typeof claims?.sub === "string" ? claims.sub : null;
    if (!userId) {
      return null;
    }
    claimsEmail = typeof claims?.email === "string" ? claims.email : null;
    claimsMeta =
      claims?.user_metadata && typeof claims.user_metadata === "object"
        ? (claims.user_metadata as Record<string, unknown>)
        : {};
  } catch {
    let user: User | null = null;
    try {
      const { data, error } = await withTimeout(supabase.auth.getUser(), AUTH_TIMEOUT_MS);
      throwIfAuthDown(error);
      user = data.user;
    } catch (error) {
      // No answer from Auth is "busy", not "signed out": the login page would be wrong.
      if (error instanceof AppError || (error instanceof Error && error.message === AUTH_TIMED_OUT)) {
        throw new AppError("The server is busy. Try again in a moment.", 503, "SERVER_BUSY");
      }
      return null;
    }
    if (!user) {
      return null;
    }
    resolvedUser = user;
    userId = user.id;
  }

  if (!hasSecretKeyEnv) {
    if (resolvedUser) {
      return mapAuthUser(resolvedUser);
    }
    return {
      id: userId,
      email: claimsEmail,
      displayName:
        (typeof claimsMeta.full_name === "string" && claimsMeta.full_name) ||
        (typeof claimsMeta.name === "string" && claimsMeta.name) ||
        (typeof claimsMeta.user_name === "string" && claimsMeta.user_name) ||
        null,
      avatarUrl: typeof claimsMeta.avatar_url === "string" ? claimsMeta.avatar_url : null,
    } satisfies UserProfile;
  }

  const admin = getSupabaseAdminClient();
  const { data: profile, error } = await admin
    .from("users")
    .select("id, email, display_name, avatar_url")
    .eq("id", userId)
    .maybeSingle();

  if (error) {
    if (isMissingSupabaseTableError(error.message)) {
      if (resolvedUser) return mapAuthUser(resolvedUser);
      return {
        id: userId,
        email: claimsEmail,
        displayName:
          (typeof claimsMeta.full_name === "string" && claimsMeta.full_name) ||
          (typeof claimsMeta.name === "string" && claimsMeta.name) ||
          (typeof claimsMeta.user_name === "string" && claimsMeta.user_name) ||
          null,
        avatarUrl: typeof claimsMeta.avatar_url === "string" ? claimsMeta.avatar_url : null,
      } satisfies UserProfile;
    }

    throw new AppError(error.message, 500, "USER_FETCH_FAILED");
  }

  if (!profile) {
    if (!resolvedUser) {
      try {
        const {
          data: { user },
        } = await withTimeout(supabase.auth.getUser(), AUTH_TIMEOUT_MS);
        if (!user) return null;
        resolvedUser = user;
      } catch {
        return null;
      }
    }
    return syncUserProfileFromAuthUser(resolvedUser);
  }

  return {
    id: profile.id,
    email: profile.email,
    displayName: profile.display_name,
    avatarUrl: profile.avatar_url,
  } satisfies UserProfile;
}

export async function requireSessionUser() {
  const user = await getSessionUser();

  if (!user) {
    redirect("/login");
  }

  return user;
}

export async function requireApiUser() {
  if (!hasBrowserSupabaseEnv) {
    throw new AppError("Supabase auth is not configured.", 500, "MISSING_SUPABASE_ENV");
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();
  throwIfAuthDown(authError);

  if (!user) {
    throw new AppError("Authentication required.", 401, "UNAUTHORIZED");
  }

  return user;
}

/**
 * For the high-frequency auction routes. getClaims() verifies the JWT locally on
 * projects with asymmetric signing keys (and falls back to a getUser() network
 * call otherwise). It does not notice a sign-out until the token expires, so
 * keep requireApiUser() for everything else.
 */
export async function requireApiUserId() {
  if (!hasBrowserSupabaseEnv) {
    throw new AppError("Supabase auth is not configured.", 500, "MISSING_SUPABASE_ENV");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error: authError } = await supabase.auth.getClaims();
  throwIfAuthDown(authError);
  const userId = data?.claims?.sub;

  if (!userId) {
    throw new AppError("Authentication required.", 401, "UNAUTHORIZED");
  }

  return userId;
}

/** requireApiUserId() for the live socket: verifies the token, never refreshes it. */
export async function requireSocketUserId() {
  const supabase = await createSupabaseReadOnlyAuthClient();
  const { data, error: authError } = await supabase.auth.getClaims();
  throwIfAuthDown(authError);
  const userId = data?.claims?.sub;

  if (!userId) {
    throw new AppError("Authentication required.", 401, "UNAUTHORIZED");
  }

  return userId;
}

export async function requireSuperAdmin() {
  const user = await requireApiUser();
  const admin = getSupabaseAdminClient();

  const { data: profile } = await admin
    .from("users")
    .select("is_superadmin")
    .eq("id", user.id)
    .maybeSingle();

  if (!profile?.is_superadmin) {
    throw new AppError("Superadmin access required.", 403, "SUPERADMIN_REQUIRED");
  }

  return user;
}
