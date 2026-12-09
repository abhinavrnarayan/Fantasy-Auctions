"use client";

import Image from "next/image";
import { useState, type ComponentType } from "react";

/**
 * The button only. The assistant and framer-motion download on first click, not
 * on every page view.
 */
export default function AiLauncher() {
  const [Widget, setWidget] = useState<ComponentType<{ defaultOpen?: boolean }> | null>(null);

  if (Widget) return <Widget defaultOpen />;

  return (
    <div className="ai-launcher-fab">
      <button
        aria-label="Open Rocky, the SFL assistant"
        className="sfl-chatbot-pulse"
        onClick={() => {
          void import("@/components/ai/auction-ai-widget").then((module) =>
            setWidget(() => module.default),
          );
        }}
        style={{
          width: "60px",
          height: "60px",
          borderRadius: "20px",
          background: "var(--surface-float)",
          border: "1px solid rgba(212, 115, 72, 0.38)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
          boxShadow: "0 14px 32px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(237, 230, 219, 0.08)",
          overflow: "hidden",
        }}
        type="button"
      >
        <Image alt="" height={42} src="/images/sfl.png" style={{ objectFit: "contain" }} width={42} />
      </button>
    </div>
  );
}
