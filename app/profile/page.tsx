import type { Metadata } from "next";
import { requireSessionUser } from "@/lib/server/auth";
import { updateDisplayNameAction } from "@/app/profile/actions";
import { ProfileAvatarViewer } from "@/components/profile/profile-avatar-viewer";
import { ProfileForm } from "@/components/profile/profile-form";
import { ActionLink } from "@/components/ui/action-link";
import { SiteLogo } from "@/components/site-logo";
import {
  HankoSeal,
  KintsugiCorner,
  KintsugiSeam,
  SeigaihaCorner,
  SumiLandscapeWatermark,
} from "@/components/wabi-sabi-ornaments";

export const metadata: Metadata = {
  title: "Profile",
  description: "View and update your SFL account details.",
  robots: { index: false, follow: false },
};

const ERRORS: Record<string, string> = {
  name_too_short: "Display name must be at least 2 characters.",
  name_too_long: "Display name cannot exceed 40 characters.",
  invalid_avatar: "Profile picture could not be saved. Try a smaller PNG, JPG, or WebP photo.",
  save_failed: "Could not save profile changes. Please try again.",
};
const NOTICES: Record<string, string> = {
  name_updated: "Profile updated successfully.",
  profile_updated: "Profile updated successfully.",
};

/* Deterministic avatar background from user id */
const COLORS = [
  "#d47348","#84a57d","#c7a96b","#9e6a52","#6d7f74","#b85b33",
];
function avatarBg(id: string) {
  return COLORS[id.charCodeAt(0) % COLORS.length];
}

function getInitials(displayName: string | null, email: string | null) {
  const src = displayName || email?.split("@")[0] || "?";
  return src
    .split(/[\s_-]+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
}

export default async function ProfilePage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireSessionUser();
  const params = (await searchParams) ?? {};

  const errorKey = typeof params.error === "string" ? params.error : null;
  const noticeKey = typeof params.notice === "string" ? params.notice : null;

  const initials = getInitials(user.displayName, user.email);
  const bg = avatarBg(user.id);
  const displayName = user.displayName || user.email?.split("@")[0] || "";

  return (
    <main className="shell">
      {/* Nav */}
      <div className="nav">
        <div>
          <div className="brand"><SiteLogo suffix="Profile" /></div>
          <div className="subtle">{user.displayName ?? user.email ?? ""}</div>
        </div>
        <div className="button-row">
          <ActionLink className="button ghost" href="/lobby" pendingLabel="Opening…">
            Lobby
          </ActionLink>
        </div>
      </div>

      <div className="profile-page-grid">
        {/* ── Avatar card ── */}
        <section className="panel profile-avatar-card wabi-surface-warm">
          <KintsugiCorner position="top-right" />
          <ProfileAvatarViewer
            avatarBg={bg}
            avatarUrl={user.avatarUrl}
            displayName={displayName}
            initials={initials}
          />

          <div className="profile-identity">
            <div className="profile-display-name">
              {user.displayName ?? <span className="subtle">No display name set</span>}
            </div>
            <div className="subtle" style={{ fontSize: "0.85rem", marginTop: "0.25rem" }}>
              {user.email}
            </div>
          </div>

          <div className="profile-uid subtle" style={{ fontSize: "0.72rem", marginTop: "0.5rem" }}>
            ID: {user.id.slice(0, 12)}…
          </div>
        </section>

        {/* ── Edit panel ── */}
        <section className="panel wabi-surface-warm">
          <SumiLandscapeWatermark variant="bamboo" />
          <div style={{ position: "relative", zIndex: 1 }}>
            <div style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem", marginBottom: "0.5rem" }}>
              <HankoSeal variant="leaf" size={22} />
              <span className="eyebrow">Identity</span>
            </div>
            <h2 style={{ marginTop: 0 }}>Edit profile</h2>
            <KintsugiSeam />

            {errorKey && ERRORS[errorKey] && (
              <div role="alert" className="notice warning" style={{ marginBottom: "1rem" }}>
                {ERRORS[errorKey]}
              </div>
            )}
            {noticeKey && NOTICES[noticeKey] && (
              <div role="status" className="notice success" style={{ marginBottom: "1rem" }}>
                {NOTICES[noticeKey]}
              </div>
            )}

            <ProfileForm
              action={updateDisplayNameAction}
              avatarBg={bg}
              defaultDisplayName={displayName}
              initialAvatarUrl={user.avatarUrl}
              initials={initials}
            />
          </div>
        </section>

        {/* ── Account info ── */}
        <section className="panel wabi-surface-warm">
          <SeigaihaCorner position="bottom-right" />
          <div style={{ position: "relative", zIndex: 1 }}>
            <h2 style={{ marginTop: 0 }}>Account details</h2>
            <dl className="profile-details-list">
              <dt>Email</dt>
              <dd>{user.email ?? "—"}</dd>
              <dt>Account ID</dt>
              <dd className="mono" style={{ fontSize: "0.8rem" }} title="Short reference only; full ID is hidden">
                {user.id.slice(0, 8)}…{user.id.slice(-4)}
              </dd>
            </dl>
          </div>
        </section>
      </div>
    </main>
  );
}
