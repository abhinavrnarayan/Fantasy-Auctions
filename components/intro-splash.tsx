"use client";

import Image from "next/image";
import { useCallback, useEffect, useState } from "react";

const FRAME_AT_MS = 1150;
const CARD_EXPAND_AT_MS = 2050;
const HERO_EXPAND_AT_MS = 3450;
const SETTLE_AT_MS = 5100;
const DONE_AT_MS = 5650;

export const INTRO_REVEAL_EVENT = "sfl:intro-reveal";

export default function IntroSplash() {
  const [phase, setPhase] = useState<number>(0);

  const dismiss = useCallback(() => {
    window.dispatchEvent(new Event(INTRO_REVEAL_EVENT));
    setPhase(6);
  }, []);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      window.dispatchEvent(new Event(INTRO_REVEAL_EVENT));
      setPhase(6);
      return;
    }

    const rafId = window.requestAnimationFrame(() => setPhase(1));
    const frameTimer = window.setTimeout(() => setPhase(2), FRAME_AT_MS);
    const cardExpandTimer = window.setTimeout(() => setPhase(3), CARD_EXPAND_AT_MS);
    const heroExpandTimer = window.setTimeout(() => {
      setPhase(4);
      window.dispatchEvent(new Event(INTRO_REVEAL_EVENT));
    }, HERO_EXPAND_AT_MS);
    const settleTimer = window.setTimeout(() => setPhase(5), SETTLE_AT_MS);
    const doneTimer = window.setTimeout(() => setPhase(6), DONE_AT_MS);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(frameTimer);
      window.clearTimeout(cardExpandTimer);
      window.clearTimeout(heroExpandTimer);
      window.clearTimeout(settleTimer);
      window.clearTimeout(doneTimer);
    };
  }, []);

  if (phase >= 6) {
    return null;
  }

  return (
    <div
      className="sfl-reveal"
      data-phase={phase}
      aria-hidden="true"
      onClick={dismiss}
    >
      <div className="sfl-reveal-frame">
        <div className="sfl-reveal-logo">
          <div className="sfl-reveal-aura" />
          <div className="sfl-reveal-ring" />
          <div className="sfl-reveal-emblem">
            <Image
              src="/images/sfl.png"
              alt="SFL"
              width={64}
              height={64}
              priority
              className="sfl-reveal-img"
            />
          </div>
          <span className="sfl-reveal-mark">SFL</span>
        </div>
      </div>
    </div>
  );
}
