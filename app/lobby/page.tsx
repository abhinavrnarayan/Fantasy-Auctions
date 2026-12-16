import { AuthSubmitButton } from "@/components/auth/auth-submit-button";
import { ActionLink } from "@/components/ui/action-link";
import { SiteLogo } from "@/components/site-logo";

import { signOutAction } from "@/app/login/actions";
import { CreateRoomForm } from "@/components/lobby/create-room-form";
import { JoinRoomForm } from "@/components/lobby/join-room-form";
import { RoomCardList } from "@/components/lobby/room-card-list";
import { DrawerSection } from "@/components/room/drawer-section";
import { hasBrowserSupabaseEnv, hasSecretKeyEnv } from "@/lib/config";
import { requireSessionUser } from "@/lib/server/auth";
import { getLobbySnapshot } from "@/lib/server/queries";
import { getSupabaseSchemaStatus } from "@/lib/supabase/schema";

export default async function LobbyPage() {
  const user = await requireSessionUser();

  if (!hasSecretKeyEnv) {
    return (
      <main className="shell">
        <div className="nav">
          <div>
            <div className="brand"><SiteLogo suffix="Lobby" /></div>
            <div className="subtle">
              {user.displayName ?? user.email ?? "Signed-in user"}
            </div>
          </div>
        </div>
        <div className="notice warning">
          The lobby is not ready yet. Finish the remaining setup to create and manage rooms.
        </div>
      </main>
    );
  }

  const schemaStatus = await getSupabaseSchemaStatus();

  if (!schemaStatus.ready) {
    return (
      <main className="shell">
        <div className="nav">
          <div>
            <div className="brand"><SiteLogo suffix="Lobby" /></div>
            <div className="subtle">
              {user.displayName ?? user.email ?? "Signed-in user"}
            </div>
          </div>
        </div>
        <div className="notice warning">
          The lobby setup is incomplete right now.
        </div>
        <div className="notice warning" style={{ marginTop: "1rem" }}>
          Finish the database setup before using rooms, auctions, and results.
          {schemaStatus.missingTable ? (
            <>
              {" "}
              Missing table: <span className="mono">public.{schemaStatus.missingTable}</span>.
            </>
          ) : null}
        </div>
      </main>
    );
  }

  const snapshot = await getLobbySnapshot(user);

  return (
    <main className="shell">
      <h1 className="sr-only">Lobby</h1>
      <div className="nav">
        <div>
          <div className="brand"><SiteLogo suffix="Lobby" /></div>
          <div className="subtle">
            {user.displayName ?? user.email ?? "Signed-in user"}
          </div>
        </div>
        <div className="button-row">
          <ActionLink className="button ghost" href="/" pendingLabel="Opening…">
            Home
          </ActionLink>
          <ActionLink className="button ghost" href="/profile" pendingLabel="Opening…">
            Profile
          </ActionLink>
          <form action={signOutAction}>
            <AuthSubmitButton
              className="button ghost"
              label="Sign out"
              pendingLabel="Signing out…"
            />
          </form>
        </div>
      </div>

      {!hasBrowserSupabaseEnv || !hasSecretKeyEnv ? (
        <div className="notice warning">
          Some room features are still being prepared.
        </div>
      ) : null}

      <section className="grid two" style={{ marginTop: "1rem" }}>
        <div className="panel">
          <div style={{ marginBottom: "0.45rem" }}>
            <span className="eyebrow">Private House</span>
          </div>
          <h2>Create a room</h2>
          <p className="subtle" style={{ marginBottom: "1rem" }}>
            Start a private SFL room with its own purse, squad size, timer, and auction settings.
          </p>
          <CreateRoomForm />
        </div>

        <div className="panel">
          <div style={{ marginBottom: "0.45rem" }}>
            <span className="eyebrow">Invite Access</span>
          </div>
          <h2>Join by code</h2>
          <p className="subtle" style={{ marginBottom: "1rem" }}>
            Enter a room code and join the auction with your group.
          </p>
          <JoinRoomForm />
        </div>
      </section>

      <div style={{ marginTop: "1.25rem" }}>
        <DrawerSection
          title="Your rooms"
          eyebrow="Rooms"
          defaultOpen={snapshot.rooms.length > 0}
          badge={
            snapshot.rooms.length > 0 ? (
              <span className="pill">{snapshot.rooms.length} room{snapshot.rooms.length !== 1 ? "s" : ""}</span>
            ) : null
          }
          accentColor="var(--panel-border)"
        >
          <RoomCardList rooms={snapshot.rooms} />
        </DrawerSection>
      </div>
    </main>
  );
}
