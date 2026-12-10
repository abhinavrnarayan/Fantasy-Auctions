"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireSessionUser } from "@/lib/server/auth";
import { cacheDel } from "@/lib/server/redis";
import { roomMembersKey } from "@/lib/server/room";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { hasSecretKeyEnv } from "@/lib/config";

const DATA_IMAGE_RE = /^data:image\/(webp|jpeg|png|gif);base64,[A-Za-z0-9+/=]+$/;
const MAX_AVATAR_DATA_CHARS = 150_000;

function isValidAvatarUrl(raw: string): boolean {
  if (DATA_IMAGE_RE.test(raw) && raw.length <= MAX_AVATAR_DATA_CHARS) {
    return true;
  }
  if (raw.length <= 500) {
    try {
      const parsed = new URL(raw);
      return parsed.protocol === "https:";
    } catch {
      return false;
    }
  }
  return false;
}

export async function updateDisplayNameAction(formData: FormData) {
  const user = await requireSessionUser();

  const raw = formData.get("displayName");
  const displayName = typeof raw === "string" ? raw.trim() : "";

  if (!displayName || displayName.length < 2) {
    redirect("/profile?error=name_too_short");
  }

  if (displayName.length > 40) {
    redirect("/profile?error=name_too_long");
  }

  const rawAvatarAction = formData.get("avatarAction");
  const avatarAction =
    rawAvatarAction === "set" || rawAvatarAction === "clear" ? rawAvatarAction : "keep";
  const rawAvatarUrl = formData.get("avatarUrl");
  const avatarUrl = typeof rawAvatarUrl === "string" ? rawAvatarUrl.trim() : "";

  if (avatarAction === "set" && !isValidAvatarUrl(avatarUrl)) {
    redirect("/profile?error=invalid_avatar");
  }

  if (hasSecretKeyEnv) {
    const admin = getSupabaseAdminClient();
    const userUpdates: { display_name: string; avatar_url?: string | null } = {
      display_name: displayName,
    };
    if (avatarAction === "set") {
      userUpdates.avatar_url = avatarUrl;
    } else if (avatarAction === "clear") {
      userUpdates.avatar_url = null;
    }

    const { error } = await admin
      .from("users")
      .update(userUpdates)
      .eq("id", user.id);

    if (error) {
      redirect("/profile?error=save_failed");
    }

    // Clear cached member lists in Redis so rooms immediately display the updated avatar/name.
    const { data: memberships } = await admin
      .from("room_members")
      .select("room_id")
      .eq("user_id", user.id);
    if (memberships && memberships.length > 0) {
      await cacheDel(...memberships.map((row) => roomMembersKey(String(row.room_id))));
    }
  }

  // Keep Supabase Auth user_metadata synced for display name (never put large data URLs in cookie metadata)
  const supabase = await createSupabaseServerClient();
  const authMetadata: Record<string, string | null> = {
    full_name: displayName,
    name: displayName,
    user_name: displayName,
  };
  if (avatarAction === "clear") {
    authMetadata.avatar_url = null;
  } else if (avatarAction === "set" && avatarUrl.startsWith("https://")) {
    authMetadata.avatar_url = avatarUrl;
  }

  await supabase.auth.updateUser({
    data: authMetadata,
  });

  revalidatePath("/profile");
  revalidatePath("/lobby");
  revalidatePath("/", "layout");
  redirect("/profile?notice=profile_updated");
}
