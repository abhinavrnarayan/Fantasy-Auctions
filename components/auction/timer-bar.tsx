"use client";

import { motion, useReducedMotion } from "framer-motion";

export function TimerBar({
  remainingSeconds,
  totalSeconds,
  isPaused,
  pausedLabel = "Paused",
}: {
  remainingSeconds: number;
  totalSeconds: number;
  isPaused: boolean;
  pausedLabel?: string;
}) {
  const reduced = useReducedMotion();
  const ratio = totalSeconds === 0 ? 0 : Math.max(0, remainingSeconds) / totalSeconds;
  const percentage = Math.max(0, Math.min(100, Math.round(ratio * 100)));

  const urgency =
    isPaused ? "paused"
    : remainingSeconds <= 5 ? "critical"
    : remainingSeconds <= 10 ? "warning"
    : "normal";

  const fillColor =
    urgency === "critical" ? "linear-gradient(90deg, #e11d48, #fb7185)"
    : urgency === "warning"  ? "linear-gradient(90deg, #d97706, #fbbf24)"
    : "linear-gradient(90deg, #f5b841, #fde68a, #38bdf8)";

  return (
    <div>
      <div className="timer-track">
        {/* Slide, do not resize: a width transition re-runs layout every frame. */}
        <div
          style={{
            height: "100%",
            borderRadius: "inherit",
            transform: `translateX(${percentage - 100}%)`,
            transition: isPaused ? "none" : "transform 1000ms linear",
          }}
        >
        <motion.div
          className="timer-fill"
          animate={
            !reduced && urgency === "critical"
              ? { scaleY: [1, 1.15, 1], opacity: [1, 0.85, 1] }
              : !reduced && urgency === "warning"
              ? { scaleY: [1, 1.05, 1] }
              : {}
          }
          transition={
            urgency === "critical"
              ? { repeat: Infinity, duration: 0.35, ease: "easeInOut" }
              : urgency === "warning"
              ? { repeat: Infinity, duration: 0.7, ease: "easeInOut" }
              : {}
          }
          style={{
            background: fillColor,
            originY: "center",
            boxShadow:
              urgency === "critical" ? "0 0 14px rgba(244,63,94,0.6)"
              : urgency === "warning" ? "0 0 10px rgba(245,158,11,0.45)"
              : undefined,
          }}
        />
        </div>
      </div>
      <div className="timer-meta">
        <span>{isPaused ? pausedLabel : "Live timer"}</span>
        <motion.strong
          key={remainingSeconds}
          animate={
            !reduced && urgency === "critical"
              ? { scale: [1, 1.18, 1] }
              : {}
          }
          transition={{ duration: 0.3 }}
          style={{
            color:
              urgency === "critical" ? "var(--danger)"
              : urgency === "warning"  ? "var(--warning)"
              : undefined,
          }}
          // The server and the browser read their clocks at different moments, so
          // this number may differ by a second. Without this, React throws away the
          // whole server page (error #418). The next tick shows the right value.
          suppressHydrationWarning
        >
          {`${remainingSeconds}s`}
        </motion.strong>
      </div>
    </div>
  );
}
