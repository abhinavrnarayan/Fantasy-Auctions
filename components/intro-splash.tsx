"use client";

import Image from "next/image";
import { useCallback, useEffect, useState } from "react";

const EXPAND_AT_MS = 680;
const SETTLE_AT_MS = 1480;
const DONE_AT_MS = 1820;
export const INTRO_SEEN_KEY = "sfl-intro-seen";
export const INTRO_REVEAL_EVENT = "sfl:intro-reveal";

export default function IntroSplash() {
  const [phase, setPhase] = useState<number>(0);

  const dismiss = useCallback(() => {
    try {
      sessionStorage.setItem(INTRO_SEEN_KEY, "1");
    } catch {
      /* ignore */
    }
    window.dispatchEvent(new Event(INTRO_REVEAL_EVENT));
    setPhase(4);
  }, []);

  useEffect(() => {
    let seen = false;
    try {
      seen = Boolean(sessionStorage.getItem(INTRO_SEEN_KEY));
    } catch {
      seen = false;
    }

    if (seen || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      try {
        sessionStorage.setItem(INTRO_SEEN_KEY, "1");
      } catch {
        /* ignore */
      }
      window.dispatchEvent(new Event(INTRO_REVEAL_EVENT));
      setPhase(4);
      return;
    }

    const rafId = window.requestAnimationFrame(() => setPhase(1));
    const expandTimer = window.setTimeout(() => {
      setPhase(2);
      window.dispatchEvent(new Event(INTRO_REVEAL_EVENT));
    }, EXPAND_AT_MS);
    const settleTimer = window.setTimeout(() => setPhase(3), SETTLE_AT_MS);
    const doneTimer = window.setTimeout(() => {
      try {
        sessionStorage.setItem(INTRO_SEEN_KEY, "1");
      } catch {
        /* ignore */
      }
      setPhase(4);
    }, DONE_AT_MS);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(expandTimer);
      window.clearTimeout(settleTimer);
      window.clearTimeout(doneTimer);
    };
  }, []);

  if (phase >= 4) {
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
          <div className="sfl-reveal-ring" />
          <div className="sfl-reveal-emblem">
            <Image
              src="/images/sfl.png"
              alt="SFL"
              width={56}
              height={56}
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
