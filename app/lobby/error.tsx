"use client";

import { useEffect } from "react";
import { ActionLink } from "@/components/ui/action-link";

export default function LobbyError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="shell" id="main-content">
      <div className="panel" style={{ textAlign: "center", padding: "3rem 2rem" }}>
        <span className="eyebrow">Error</span>
        <h1 className="page-title" style={{ marginTop: "0.5rem" }}>Something went wrong</h1>
        <p className="subtle" style={{ marginTop: "0.5rem" }}>
          {/* A digest means a server error: production hides its message behind a placeholder. */}
          {error.digest || !error.message ? "This page could not be loaded. Please try again." : error.message}
        </p>
        {/* The server log has this error under the same digest: quote it when you report it. */}
        {error.digest ? (
          <p className="subtle mono" style={{ marginTop: "0.4rem", fontSize: "0.8rem" }}>Reference: {error.digest}</p>
        ) : null}
        <div className="button-row" style={{ justifyContent: "center", marginTop: "1.5rem" }}>
          <button className="button" type="button" onClick={() => reset()}>
            Try again
          </button>
          <ActionLink className="button ghost" href="/lobby" pendingLabel="Opening…">
            Back to lobby
          </ActionLink>
        </div>
      </div>
    </main>
  );
}
