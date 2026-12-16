"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTheme } from "@/components/theme/theme-provider";

const NUM_POINTS = 72;
const SPRING_K = 0.028;
const DAMPING = 0.03;
const SPREAD = 0.25;
const CRACK_TAP_THRESHOLD = 4;

type OrbPhase = "intact" | "shattered";

interface Ripple {
  x: number;
  y: number;
  r: number;
  alpha: number;
}

interface CrackPoint {
  x: number;
  y: number;
}

interface CrackLine {
  pts: CrackPoint[];
  revealAt: number;
  width: number;
}

interface RestingShard {
  x: number;
  y: number;
  rot: number;
  size: number;
  skew: number;
}

interface SprayDot {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  alpha: number;
}

interface GlassShard {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vRot: number;
  size: number;
  skew: number;
  alpha: number;
}

interface LeakDrop {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  alpha: number;
  splashed: boolean;
}

function getDayFillInfo(now = new Date()): { fillRatio: number; label: string } {
  const secondsSinceMidnight =
    now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
  // 12:00 AM (00:00) => 1.00 full, 12:00 PM (12:00) => 0.50 half, drains toward midnight
  const fillRatio = Math.max(0, Math.min(1, 1 - secondsSinceMidnight / 86400));
  const timeText = now.toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
  return {
    fillRatio,
    label: `${timeText} · ${Math.round(fillRatio * 100)}%`,
  };
}

function createCrackTree(
  originX: number,
  originY: number,
  orbSize: number,
  baseStress: number
): CrackLine[] {
  const lines: CrackLine[] = [];
  const branches = 3 + Math.floor(Math.random() * 3);
  const cx = orbSize / 2;
  const cy = orbSize / 2;
  const maxR = orbSize * 0.48;

  for (let b = 0; b < branches; b++) {
    const baseAngle =
      (Math.PI * 2 * b) / branches + (Math.random() - 0.5) * 0.65;
    const pts: CrackPoint[] = [{ x: originX, y: originY }];
    let curX = originX;
    let curY = originY;
    let angle = baseAngle;
    const segs = 4 + Math.floor(Math.random() * 4);
    const segLen = 14 + Math.random() * 14;

    for (let s = 0; s < segs; s++) {
      angle += (Math.random() - 0.5) * 0.85;
      curX += Math.cos(angle) * segLen;
      curY += Math.sin(angle) * segLen;
      // Keep crack tips inside glass dome
      const dx = curX - cx;
      const dy = curY - cy;
      const dist = Math.hypot(dx, dy);
      if (dist > maxR) {
        curX = cx + (dx / dist) * maxR;
        curY = cy + (dy / dist) * maxR;
      }
      pts.push({ x: curX, y: curY });

      // Occasional secondary fork
      if (s === 1 && Math.random() > 0.38) {
        const forkAngle = angle + (Math.random() > 0.5 ? 0.65 : -0.65);
        const f1x = curX + Math.cos(forkAngle) * (segLen * 0.85);
        const f1y = curY + Math.sin(forkAngle) * (segLen * 0.85);
        const f2x = f1x + Math.cos(forkAngle + (Math.random() - 0.5) * 0.5) * (segLen * 0.75);
        const f2y = f1y + Math.sin(forkAngle + (Math.random() - 0.5) * 0.5) * (segLen * 0.75);
        lines.push({
          pts: [{ x: curX, y: curY }, { x: f1x, y: f1y }, { x: f2x, y: f2y }],
          revealAt: Math.min(0.95, baseStress / 100 + 0.08 + Math.random() * 0.14),
          width: 0.9 + Math.random() * 0.6,
        });
      }
    }

    lines.push({
      pts,
      revealAt: Math.max(0.08, Math.min(0.96, baseStress / 100 - 0.04 + b * 0.03)),
      width: 1.15 + Math.random() * 0.95,
    });
  }

  return lines;
}

function createShatterCutouts(
  impactX: number,
  impactY: number,
  orbSize: number
): { hole: CrackPoint[]; rimNotches: CrackPoint[][]; webArcs: CrackLine[] } {
  const cx = orbSize / 2;
  const cy = orbSize / 2;
  const radius = orbSize / 2 - 4;
  // Pull impact slightly inward so blowout opens clearly across center
  const hx = cx * 0.42 + impactX * 0.58;
  const hy = cy * 0.42 + impactY * 0.58;

  const hole: CrackPoint[] = [];
  const spikes = 16;
  for (let i = 0; i < spikes; i++) {
    const ang = (Math.PI * 2 * i) / spikes + (Math.random() - 0.5) * 0.18;
    const jaggedR = (i % 2 === 0 ? 52 : 31) + Math.random() * 24;
    let px = hx + Math.cos(ang) * jaggedR;
    let py = hy + Math.sin(ang) * jaggedR;
    const d = Math.hypot(px - cx, py - cy);
    if (d > radius * 0.86) {
      px = cx + ((px - cx) / d) * radius * 0.86;
      py = cy + ((py - cy) / d) * radius * 0.86;
    }
    hole.push({ x: px, y: py });
  }

  // Rim chunks blown off the outer circle (especially bottom & edges)
  const notchAngles = [Math.PI * 0.5, Math.PI * 0.14, Math.PI * 0.88, Math.PI * 1.42];
  const rimNotches: CrackPoint[][] = notchAngles.map((baseAng, idx) => {
    const span = idx === 0 ? 0.36 : 0.22 + Math.random() * 0.1;
    const depth = idx === 0 ? 34 : 20 + Math.random() * 14;
    const a1 = baseAng - span;
    const a2 = baseAng + span;
    return [
      { x: cx + Math.cos(a1) * (radius + 6), y: cy + Math.sin(a1) * (radius + 6) },
      { x: cx + Math.cos(a1 + span * 0.45) * (radius - depth * 0.65), y: cy + Math.sin(a1 + span * 0.45) * (radius - depth * 0.65) },
      { x: cx + Math.cos(baseAng) * (radius - depth), y: cy + Math.sin(baseAng) * (radius - depth) },
      { x: cx + Math.cos(a2 - span * 0.45) * (radius - depth * 0.6), y: cy + Math.sin(a2 - span * 0.45) * (radius - depth * 0.6) },
      { x: cx + Math.cos(a2) * (radius + 6), y: cy + Math.sin(a2) * (radius + 6) },
    ];
  });

  // Concentric spiderweb fracture rings radiating out from impact
  const webArcs: CrackLine[] = [];
  for (const ringR of [48, 76, 106]) {
    const segs = 12;
    for (let s = 0; s < segs; s++) {
      if (Math.random() < 0.22) continue;
      const aStart = (Math.PI * 2 * s) / segs;
      const aEnd = (Math.PI * 2 * (s + 1)) / segs;
      const midA = (aStart + aEnd) / 2;
      const pts: CrackPoint[] = [
        { x: hx + Math.cos(aStart) * ringR, y: hy + Math.sin(aStart) * ringR },
        { x: hx + Math.cos(midA) * (ringR + (Math.random() - 0.5) * 10), y: hy + Math.sin(midA) * (ringR + (Math.random() - 0.5) * 10) },
        { x: hx + Math.cos(aEnd) * ringR, y: hy + Math.sin(aEnd) * ringR },
      ];
      webArcs.push({ pts, revealAt: 0.9, width: 0.95 });
    }
  }

  return { hole, rimNotches, webArcs };
}

/**
 * Interactive Wabi-Sabi water orb aligned to the 24-hour clock
 * (12 AM midnight = full, 12 PM noon = half), with high sensitivity waves,
 * 3D glass tilt, and tap/hold cracking, glass shatter, and liquid leaking.
 */
export function HomeLiquidSphere() {
  const { theme } = useTheme();
  const shellRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fxCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const heightsRef = useRef<Float32Array>(new Float32Array(NUM_POINTS));
  const velocitiesRef = useRef<Float32Array>(new Float32Array(NUM_POINTS));
  const ripplesRef = useRef<Ripple[]>([]);
  const sprayRef = useRef<SprayDot[]>([]);
  const cracksRef = useRef<CrackLine[]>([]);
  const shardsRef = useRef<GlassShard[]>([]);
  const restingShardsRef = useRef<RestingShard[]>([]);
  const shatterCutoutRef = useRef<{
    hole: CrackPoint[];
    rimNotches: CrackPoint[][];
    webArcs: CrackLine[];
  } | null>(null);
  const leaksRef = useRef<LeakDrop[]>([]);

  const lastPointerRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const targetTiltRef = useRef<{ rx: number; ry: number; glx: number; gly: number }>({
    rx: 0,
    ry: 0,
    glx: 0.68,
    gly: 0.46,
  });
  const currentTiltRef = useRef<{ rx: number; ry: number; glx: number; gly: number }>({
    rx: 0,
    ry: 0,
    glx: 0.68,
    gly: 0.46,
  });

  const targetDayFillRef = useRef<number>(0.5);
  const displayedFillRef = useRef<number>(0.5);
  const stressRef = useRef<number>(0);
  const tapCountRef = useRef<number>(0);
  const lastTapTimeRef = useRef<number>(0);
  const holdingRef = useRef<{ down: boolean; since: number; x: number; y: number }>({
    down: false,
    since: 0,
    x: 0.5,
    y: 0.5,
  });
  const shakeRef = useRef<number>(0);
  const phaseRef = useRef<{ state: OrbPhase; enteredAt: number }>({
    state: "intact",
    enteredAt: 0,
  });
  const puddleLevelRef = useRef<number>(0);
  const activeRef = useRef<boolean>(false);

  const [active, setActive] = useState(false);
  const [orbPhase, setOrbPhase] = useState<OrbPhase>("intact");
  const [crackStage, setCrackStage] = useState<0 | 1 | 2 | 3>(0);
  const [timeBadge, setTimeBadge] = useState<string>("");

  const injectSplash = useCallback(
    (
      normX: number,
      normY: number,
      impulse: number,
      addRipple = true,
      spawnSpray = false
    ) => {
      const idx = Math.max(1, Math.min(NUM_POINTS - 2, Math.round(normX * (NUM_POINTS - 1))));
      const clamped = Math.max(-18, Math.min(18, impulse));
      const velocities = velocitiesRef.current;
      velocities[idx] += clamped;
      if (idx > 1) velocities[idx - 1] += clamped * 0.58;
      if (idx < NUM_POINTS - 2) velocities[idx + 1] += clamped * 0.58;
      if (idx > 2) velocities[idx - 2] += clamped * 0.22;
      if (idx < NUM_POINTS - 3) velocities[idx + 2] += clamped * 0.22;

      if (addRipple && ripplesRef.current.length < 12) {
        ripplesRef.current.push({
          x: normX,
          y: normY,
          r: 4,
          alpha: 0.78,
        });
      }

      if (spawnSpray && Math.abs(clamped) >= 13 && sprayRef.current.length < 18) {
        const count = Math.min(3, Math.max(1, Math.round(Math.abs(clamped) / 6)));
        for (let i = 0; i < count; i++) {
          sprayRef.current.push({
            x: normX * 280 + (Math.random() - 0.5) * 20,
            y: normY * 280 + (Math.random() - 0.5) * 10,
            vx: (Math.random() - 0.5) * 2.4,
            vy: -1.2 - Math.random() * 2.2,
            r: 1.3 + Math.random() * 1.8,
            alpha: 0.84,
          });
        }
      }
    },
    []
  );

  const triggerShatter = useCallback(
    (impactX: number, impactY: number) => {
      if (phaseRef.current.state === "shattered") return;
      const now = performance.now();
      phaseRef.current = { state: "shattered", enteredAt: now };
      setOrbPhase("shattered");
      setCrackStage(3);
      holdingRef.current.down = false;
      shakeRef.current = 14;
      puddleLevelRef.current = 0;

      // Build jagged missing-glass hole, rim chunks & spiderweb arcs
      const cutout = createShatterCutouts(impactX * 280, impactY * 280, 280);
      shatterCutoutRef.current = cutout;
      cracksRef.current = [
        ...cracksRef.current,
        ...createCrackTree(impactX * 280, impactY * 280, 280, 100),
        ...cutout.webArcs,
      ];

      // Massive wave recoil inside broken orb
      injectSplash(impactX, impactY, 26, true, true);

      // Spawn polygonal flying glass shards on FX canvas (370 x 426, center at 185, 187.4)
      const fxW = 370;
      const fxH = 426;
      const cx = fxW * 0.5;
      const cy = fxH * 0.44;
      const orbR = 136;

      const newShards: GlassShard[] = [];
      for (let i = 0; i < 36; i++) {
        const ang = (Math.PI * 2 * i) / 36 + (Math.random() - 0.5) * 0.35;
        const dist = orbR * (0.15 + Math.random() * 0.8);
        const sx = cx + Math.cos(ang) * dist;
        const sy = cy + Math.sin(ang) * dist;
        const speed = 2.8 + Math.random() * 5.8;
        newShards.push({
          x: sx,
          y: sy,
          vx: Math.cos(ang) * speed + (Math.random() - 0.5) * 1.6,
          vy: Math.sin(ang) * speed - 1.6 - Math.random() * 2.4,
          rot: Math.random() * Math.PI * 2,
          vRot: (Math.random() - 0.5) * 0.28,
          size: 8 + Math.random() * 15,
          skew: 0.4 + Math.random() * 0.55,
          alpha: 0.96,
        });
      }
      shardsRef.current = newShards;

      // Scatter resting shards on the floor below the broken glass
      const settled: RestingShard[] = [];
      for (let i = 0; i < 12; i++) {
        settled.push({
          x: cx + (Math.random() - 0.5) * 190,
          y: fxH - 25 + (Math.random() - 0.5) * 9,
          rot: Math.random() * Math.PI * 2,
          size: 6 + Math.random() * 9,
          skew: 0.4 + Math.random() * 0.5,
        });
      }
      restingShardsRef.current = settled;
    },
    [injectSplash]
  );

  // Sync live local clock & daily liquid fill target (only while intact; broken orb stays drained until refresh)
  useEffect(() => {
    const syncClock = () => {
      if (phaseRef.current.state === "shattered") return;
      const info = getDayFillInfo();
      targetDayFillRef.current = info.fillRatio;
      setTimeBadge(info.label);
    };
    syncClock();
    displayedFillRef.current = targetDayFillRef.current;
    const id = window.setInterval(syncClock, 15000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const fxCanvas = fxCanvasRef.current;
    if (!canvas || !fxCanvas) return;
    const ctx = canvas.getContext("2d");
    const fxCtx = fxCanvas.getContext("2d");
    if (!ctx || !fxCtx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const size = 280;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const fxW = 370;
    const fxH = 426;
    fxCanvas.width = fxW * dpr;
    fxCanvas.height = fxH * dpr;
    fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const isLight = theme === "light";

    if (!reducedMotion) {
      injectSplash(0.5, 0.55, 8.5, false, false);
    }

    let rafId = 0;
    let phase = 0;
    let prevStage: 0 | 1 | 2 | 3 = 0;
    let lastFrameTime = performance.now();

    const step = (now: number) => {
      const dtSec = Math.min(0.05, Math.max(0.008, (now - lastFrameTime) / 1000));
      lastFrameTime = now;

      const heights = heightsRef.current;
      const velocities = velocitiesRef.current;

      // Update press-and-hold fracture stress (only once initial tap threshold is passed)
      if (phaseRef.current.state === "intact") {
        if (
          tapCountRef.current > CRACK_TAP_THRESHOLD &&
          holdingRef.current.down &&
          now - holdingRef.current.since > 260
        ) {
          stressRef.current = Math.min(100, stressRef.current + 24 * dtSec);
          shakeRef.current = Math.max(shakeRef.current, 1.2 + (stressRef.current / 100) * 3.6);
          if (Math.random() < 0.14 && cracksRef.current.length < 36) {
            const hx = holdingRef.current.x * size + (Math.random() - 0.5) * 38;
            const hy = holdingRef.current.y * size + (Math.random() - 0.5) * 38;
            cracksRef.current.push(...createCrackTree(hx, hy, size, stressRef.current));
          }
          if (stressRef.current >= 100) {
            triggerShatter(holdingRef.current.x, holdingRef.current.y);
          }
        } else if (now - lastTapTimeRef.current > 4000) {
          tapCountRef.current = 0;
          if (stressRef.current > 0) {
            stressRef.current = Math.max(0, stressRef.current - 3.2 * dtSec);
            if (stressRef.current <= 1) {
              cracksRef.current = [];
            }
          }
        }

        const nextStage: 0 | 1 | 2 | 3 =
          stressRef.current >= 72 ? 3 : stressRef.current >= 42 ? 2 : stressRef.current >= 14 ? 1 : 0;
        if (nextStage !== prevStage) {
          prevStage = nextStage;
          setCrackStage(nextStage);
        }
      }

      // Broken orb stays shattered & empty until page refresh
      if (phaseRef.current.state === "shattered") {
        // Drain completely to 0 as liquid pours out bottom fracture
        displayedFillRef.current = Math.max(
          0,
          displayedFillRef.current - Math.max(0.06, displayedFillRef.current * 1.6) * dtSec
        );
        if (displayedFillRef.current < 0.008) {
          displayedFillRef.current = 0;
        }
      } else {
        displayedFillRef.current +=
          (targetDayFillRef.current - displayedFillRef.current) * Math.min(1, dtSec * 4.5);
      }

      // Smooth 3D glass tilt + micro vibration shake
      const curTilt = currentTiltRef.current;
      const tgtTilt = targetTiltRef.current;
      curTilt.rx += (tgtTilt.rx - curTilt.rx) * 0.14;
      curTilt.ry += (tgtTilt.ry - curTilt.ry) * 0.14;
      curTilt.glx += (tgtTilt.glx - curTilt.glx) * 0.14;
      curTilt.gly += (tgtTilt.gly - curTilt.gly) * 0.14;

      if (shakeRef.current > 0.05) {
        shakeRef.current *= 0.88;
      } else {
        shakeRef.current = 0;
      }

      if (shellRef.current && !reducedMotion) {
        const sx = shakeRef.current ? Math.sin(now * 0.09) * shakeRef.current : 0;
        const sy = shakeRef.current ? Math.cos(now * 0.11) * shakeRef.current * 0.7 : 0;
        const scale =
          phaseRef.current.state === "shattered" ? 0.985 : activeRef.current ? 1.035 : 1;
        shellRef.current.style.transform = `translate3d(${sx.toFixed(2)}px, ${sy.toFixed(2)}px, 0) perspective(720px) rotateX(${curTilt.rx.toFixed(2)}deg) rotateY(${curTilt.ry.toFixed(2)}deg) scale(${scale})`;
      }

      // 1D wave spring simulation (smooth, balanced sensitivity)
      if (!reducedMotion) {
        phase += 0.034;
        const sloshBias = curTilt.ry * 0.012;
        heights[1] += Math.sin(phase) * 0.09 - sloshBias;
        heights[NUM_POINTS - 2] += Math.cos(phase * 0.9) * 0.09 + sloshBias;

        for (let i = 0; i < NUM_POINTS; i++) {
          const force = -SPRING_K * heights[i] - DAMPING * velocities[i];
          velocities[i] += force;
          heights[i] += velocities[i];
        }

        for (let pass = 0; pass < 2; pass++) {
          for (let i = 0; i < NUM_POINTS; i++) {
            if (i > 0) {
              const delta = SPREAD * (heights[i] - heights[i - 1]);
              velocities[i - 1] += delta;
            }
            if (i < NUM_POINTS - 1) {
              const delta = SPREAD * (heights[i] - heights[i + 1]);
              velocities[i + 1] += delta;
            }
          }
        }
      }

      ctx.clearRect(0, 0, size, size);
      fxCtx.clearRect(0, 0, fxW, fxH);

      const cx = size / 2;
      const cy = size / 2;
      const radius = size / 2 - 4;
      // Map 0..1 day fill into inner dome vertically (0.5 => exact center equator)
      const visualFill = 0.04 + displayedFillRef.current * 0.92;
      const waterLevel = cy + radius * (1 - 2 * visualFill);

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.clip();

      // Inner glass vessel backdrop
      const orbBg = ctx.createRadialGradient(
        cx * curTilt.glx,
        cy * curTilt.gly,
        10,
        cx,
        cy,
        radius
      );
      if (isLight) {
        orbBg.addColorStop(0, "rgba(255, 255, 255, 0.95)");
        orbBg.addColorStop(0.65, "rgba(226, 236, 250, 0.92)");
        orbBg.addColorStop(1, "rgba(198, 214, 240, 0.95)");
      } else {
        orbBg.addColorStop(0, "rgba(16, 24, 44, 0.94)");
        orbBg.addColorStop(0.68, "rgba(8, 12, 24, 0.96)");
        orbBg.addColorStop(1, "rgba(4, 6, 12, 0.99)");
      }
      ctx.fillStyle = orbBg;
      ctx.fillRect(0, 0, size, size);

      if (displayedFillRef.current > 0.015) {
        // Back wave (antique gold shimmer)
        ctx.beginPath();
        ctx.moveTo(0, size);
        for (let i = 0; i < NUM_POINTS; i++) {
          const x = (i / (NUM_POINTS - 1)) * size;
          const mirrorIdx = NUM_POINTS - 1 - i;
          const tiltSlope = (i / (NUM_POINTS - 1) - 0.5) * curTilt.ry * 0.8;
          const y =
            waterLevel +
            4 +
            tiltSlope +
            heights[mirrorIdx] * 0.68 +
            Math.cos(phase + i * 0.15) * 2.5;
          ctx.lineTo(x, y);
        }
        ctx.lineTo(size, size);
        ctx.closePath();
        const backGrad = ctx.createLinearGradient(0, waterLevel - 18, 0, size);
        backGrad.addColorStop(
          0,
          isLight ? "rgba(245, 184, 65, 0.54)" : "rgba(253, 230, 138, 0.45)"
        );
        backGrad.addColorStop(
          1,
          isLight ? "rgba(217, 147, 38, 0.72)" : "rgba(180, 118, 24, 0.78)"
        );
        ctx.fillStyle = backGrad;
        ctx.fill();

        // Front primary wave (deep Celestial Ice-Blue & Midnight Sea cosmic liquid)
        ctx.beginPath();
        ctx.moveTo(0, size);
        for (let i = 0; i < NUM_POINTS; i++) {
          const x = (i / (NUM_POINTS - 1)) * size;
          const tiltSlope = (i / (NUM_POINTS - 1) - 0.5) * curTilt.ry * 1.05;
          const y =
            waterLevel +
            tiltSlope +
            heights[i] +
            Math.sin(phase * 1.18 + i * 0.13) * 2.1;
          ctx.lineTo(x, y);
        }
        ctx.lineTo(size, size);
        ctx.closePath();
        const frontGrad = ctx.createLinearGradient(0, waterLevel - 18, 0, size);
        frontGrad.addColorStop(
          0,
          isLight ? "rgba(56, 189, 248, 0.88)" : "rgba(125, 211, 252, 0.9)"
        );
        frontGrad.addColorStop(
          0.48,
          isLight ? "rgba(14, 165, 233, 0.92)" : "rgba(14, 165, 233, 0.92)"
        );
        frontGrad.addColorStop(
          1,
          isLight ? "rgba(12, 74, 110, 0.96)" : "rgba(8, 28, 58, 0.98)"
        );
        ctx.fillStyle = frontGrad;
        ctx.fill();

        // Meniscus crest highlight
        ctx.beginPath();
        for (let i = 0; i < NUM_POINTS; i++) {
          const x = (i / (NUM_POINTS - 1)) * size;
          const tiltSlope = (i / (NUM_POINTS - 1) - 0.5) * curTilt.ry * 1.05;
          const y =
            waterLevel +
            tiltSlope +
            heights[i] +
            Math.sin(phase * 1.18 + i * 0.13) * 2.1;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = isLight
          ? "rgba(255, 255, 255, 0.94)"
          : "rgba(253, 230, 138, 0.82)";
        ctx.lineWidth = 2.2;
        ctx.stroke();
      }

      // Touch / hover ripple rings
      const nextRipples: Ripple[] = [];
      for (const rp of ripplesRef.current) {
        ctx.beginPath();
        ctx.ellipse(rp.x * size, rp.y * size, rp.r * 1.45, rp.r * 0.55, 0, 0, Math.PI * 2);
        ctx.strokeStyle = isLight
          ? `rgba(14, 165, 233, ${rp.alpha})`
          : `rgba(186, 230, 253, ${rp.alpha * 0.86})`;
        ctx.lineWidth = 1.6;
        ctx.stroke();

        rp.r += 2.6;
        rp.alpha *= 0.92;
        if (rp.alpha > 0.04 && rp.r < radius) {
          nextRipples.push(rp);
        }
      }
      ripplesRef.current = nextRipples;

      // Sensitive liquid spray droplets
      const nextSpray: SprayDot[] = [];
      for (const sp of sprayRef.current) {
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, sp.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(253, 230, 138, ${sp.alpha})`;
        ctx.fill();
        sp.x += sp.vx;
        sp.y += sp.vy;
        sp.vy += 0.22;
        sp.alpha *= 0.94;
        if (sp.alpha > 0.06 && sp.y < size) {
          nextSpray.push(sp);
        }
      }
      sprayRef.current = nextSpray;

      // Render progressive glass cracks & stress veins inside orb
      const stressNorm = phaseRef.current.state === "shattered" ? 1 : stressRef.current / 100;
      if (cracksRef.current.length > 0 && stressNorm > 0.05) {
        const crackAlpha =
          phaseRef.current.state === "shattered"
            ? 0.92
            : Math.min(0.95, 0.35 + stressNorm * 0.65);

        for (const c of cracksRef.current) {
          if (stressNorm < c.revealAt) continue;
          ctx.beginPath();
          for (let i = 0; i < c.pts.length; i++) {
            const p = c.pts[i];
            if (i === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
          }
          // Dark fracture core + bright glass edge refraction
          ctx.strokeStyle = isLight
            ? `rgba(15, 23, 42, ${crackAlpha * 0.72})`
            : `rgba(255, 255, 255, ${crackAlpha * 0.94})`;
          ctx.lineWidth = c.width + 0.75;
          ctx.stroke();

          ctx.strokeStyle =
            phaseRef.current.state === "shattered"
              ? `rgba(186, 230, 253, ${crackAlpha * 0.8})`
              : `rgba(245, 184, 65, ${crackAlpha * 0.86})`;
          ctx.lineWidth = c.width * 0.55;
          ctx.stroke();
        }
      }

      // Dynamic specular glass glare shifted by tilt
      ctx.beginPath();
      ctx.ellipse(
        cx * curTilt.glx,
        cy * curTilt.gly,
        radius * 0.42,
        radius * 0.16,
        -0.48 + curTilt.ry * 0.02,
        0,
        Math.PI * 2
      );
      ctx.fillStyle =
        phaseRef.current.state === "shattered"
          ? "rgba(255, 255, 255, 0.07)"
          : isLight
            ? "rgba(255, 255, 255, 0.54)"
            : "rgba(243, 237, 226, 0.14)";
      ctx.fill();

      // If shattered, punch out realistic jagged missing-glass hole & broken rim chunks
      const cutout = shatterCutoutRef.current;
      if (phaseRef.current.state === "shattered" && cutout) {
        ctx.globalCompositeOperation = "destination-out";

        // Center blowout hole
        ctx.beginPath();
        cutout.hole.forEach((p, idx) => {
          if (idx === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.closePath();
        ctx.fillStyle = "#000";
        ctx.fill();

        // Outer blown-out rim notches
        for (const notch of cutout.rimNotches) {
          ctx.beginPath();
          notch.forEach((p, idx) => {
            if (idx === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
          });
          ctx.closePath();
          ctx.fill();
        }

        // Draw crisp fractured glass thickness bevel along the jagged edges
        ctx.globalCompositeOperation = "source-over";
        const drawFractureEdge = (poly: CrackPoint[], closed: boolean) => {
          ctx.beginPath();
          poly.forEach((p, idx) => {
            if (idx === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
          });
          if (closed) ctx.closePath();
          ctx.strokeStyle = isLight ? "rgba(28, 22, 18, 0.58)" : "rgba(0, 0, 0, 0.72)";
          ctx.lineWidth = 3.2;
          ctx.stroke();

          ctx.strokeStyle = isLight ? "rgba(255, 255, 255, 0.9)" : "rgba(240, 244, 248, 0.85)";
          ctx.lineWidth = 1.35;
          ctx.stroke();
        };

        drawFractureEdge(cutout.hole, true);
        for (const notch of cutout.rimNotches) {
          drawFractureEdge(notch.slice(1, -1), false);
        }

        // Outer broken circular glass rim trace
        ctx.beginPath();
        ctx.arc(cx, cy, radius - 0.8, 0, Math.PI * 2);
        ctx.strokeStyle = isLight ? "rgba(170, 152, 128, 0.45)" : "rgba(230, 220, 206, 0.28)";
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }

      ctx.restore();

      // ── Outer FX Canvas: Seeping droplets, Shattering Shards, and Leaking Streams ──
      const fxCenterX = fxW * 0.5;
      const fxCenterY = fxH * 0.44;
      const fxBottomY = fxCenterY + radius;

      // Spawn subtle seepage drips while heavily cracked (>= 55% stress)
      if (
        phaseRef.current.state === "intact" &&
        stressRef.current >= 55 &&
        displayedFillRef.current > 0.04 &&
        Math.random() < (stressRef.current - 45) / 420 &&
        leaksRef.current.length < 40
      ) {
        leaksRef.current.push({
          x: fxCenterX + (Math.random() - 0.5) * 76,
          y: fxBottomY - 6,
          vx: (Math.random() - 0.5) * 0.45,
          vy: 1.2 + Math.random() * 1.1,
          r: 2.2 + Math.random() * 1.8,
          alpha: 0.9,
          splashed: false,
        });
      }

      // Spawn active liquid leak streams while glass is shattered & still draining
      if (phaseRef.current.state === "shattered" && displayedFillRef.current > 0.008) {
        const leakRate = Math.max(1, Math.round(displayedFillRef.current * 6));
        for (let k = 0; k < leakRate; k++) {
          if (leaksRef.current.length < 120) {
            const spoutOffset = (Math.random() - 0.5) * 95;
            leaksRef.current.push({
              x: fxCenterX + spoutOffset,
              y: fxBottomY - 18 + Math.random() * 14,
              vx: spoutOffset * 0.018 + (Math.random() - 0.5) * 1.6,
              vy: 1.8 + Math.random() * 2.9,
              r: 2.6 + Math.random() * 3.6,
              alpha: 0.95,
              splashed: false,
            });
          }
        }
        puddleLevelRef.current = Math.min(1, puddleLevelRef.current + dtSec * 1.1);
      } else if (phaseRef.current.state === "shattered") {
        // Slowly fade leaked puddle after orb drains empty
        puddleLevelRef.current = Math.max(0.18, puddleLevelRef.current - dtSec * 0.08);
      } else {
        puddleLevelRef.current = Math.max(0, puddleLevelRef.current - dtSec * 0.35);
      }

      // Draw puddle below the shattered orb
      if (puddleLevelRef.current > 0.02) {
        const puddleY = fxH - 22;
        const pw = 45 + puddleLevelRef.current * 115;
        const ph = 6 + puddleLevelRef.current * 10;
        const puddleGrad = fxCtx.createRadialGradient(fxCenterX, puddleY, 4, fxCenterX, puddleY, pw);
        puddleGrad.addColorStop(0, `rgba(56, 189, 248, ${0.72 * puddleLevelRef.current})`);
        puddleGrad.addColorStop(0.65, `rgba(14, 165, 233, ${0.46 * puddleLevelRef.current})`);
        puddleGrad.addColorStop(1, "rgba(14, 165, 233, 0)");
        fxCtx.beginPath();
        fxCtx.ellipse(fxCenterX, puddleY, pw, ph, 0, 0, Math.PI * 2);
        fxCtx.fillStyle = puddleGrad;
        fxCtx.fill();
      }

      // Animate & draw leaking liquid droplets
      const nextLeaks: LeakDrop[] = [];
      const floorY = fxH - 24;
      for (const drop of leaksRef.current) {
        drop.x += drop.vx;
        drop.y += drop.vy;
        drop.vy += 0.28;

        if (!drop.splashed && drop.y >= floorY) {
          drop.splashed = true;
          drop.y = floorY;
          drop.vy = -(0.6 + Math.random() * 1.4);
          drop.vx = (Math.random() - 0.5) * 3.6;
          drop.r *= 0.72;
        }

        const stretch = drop.splashed ? 1 : Math.min(2.4, 1 + drop.vy * 0.12);
        fxCtx.save();
        fxCtx.translate(drop.x, drop.y);
        fxCtx.scale(1 / Math.sqrt(stretch), stretch);
        fxCtx.beginPath();
        fxCtx.arc(0, 0, drop.r, 0, Math.PI * 2);
        fxCtx.fillStyle = isLight
          ? `rgba(14, 165, 233, ${drop.alpha})`
          : `rgba(125, 211, 252, ${drop.alpha})`;
        fxCtx.fill();
        fxCtx.restore();

        if (drop.splashed) {
          drop.alpha *= 0.86;
        }
        if (drop.alpha > 0.06 && drop.y <= fxH) {
          nextLeaks.push(drop);
        }
      }
      leaksRef.current = nextLeaks;

      // Animate & draw flying broken glass shards
      const nextShards: GlassShard[] = [];
      for (const sh of shardsRef.current) {
        sh.x += sh.vx;
        sh.y += sh.vy;
        sh.vy += 0.24;
        sh.rot += sh.vRot;
        sh.alpha *= 0.975;

        fxCtx.save();
        fxCtx.translate(sh.x, sh.y);
        fxCtx.rotate(sh.rot);
        fxCtx.beginPath();
        fxCtx.moveTo(-sh.size * 0.55, -sh.size * 0.35);
        fxCtx.lineTo(sh.size * 0.65, -sh.size * 0.1 * sh.skew);
        fxCtx.lineTo(-sh.size * 0.12, sh.size * 0.62);
        fxCtx.closePath();
        fxCtx.fillStyle = isLight
          ? `rgba(255, 255, 255, ${sh.alpha * 0.78})`
          : `rgba(226, 240, 255, ${sh.alpha * 0.44})`;
        fxCtx.fill();
        fxCtx.strokeStyle = `rgba(186, 230, 253, ${sh.alpha * 0.88})`;
        fxCtx.lineWidth = 1.1;
        fxCtx.stroke();
        fxCtx.restore();

        if (sh.alpha > 0.06 && sh.y < fxH + 20) {
          nextShards.push(sh);
        }
      }
      shardsRef.current = nextShards;

      // Draw resting glass shards on the floor while shattered
      if (phaseRef.current.state === "shattered" && restingShardsRef.current.length > 0) {
        for (const rsh of restingShardsRef.current) {
          fxCtx.save();
          fxCtx.translate(rsh.x, rsh.y);
          fxCtx.rotate(rsh.rot);
          fxCtx.beginPath();
          fxCtx.moveTo(-rsh.size * 0.55, -rsh.size * 0.3);
          fxCtx.lineTo(rsh.size * 0.65, -rsh.size * 0.08 * rsh.skew);
          fxCtx.lineTo(-rsh.size * 0.1, rsh.size * 0.55);
          fxCtx.closePath();
          fxCtx.fillStyle = isLight ? "rgba(255, 252, 245, 0.72)" : "rgba(235, 224, 206, 0.38)";
          fxCtx.fill();
          fxCtx.strokeStyle = isLight ? "rgba(60, 48, 38, 0.55)" : "rgba(235, 242, 248, 0.65)";
          fxCtx.lineWidth = 1;
          fxCtx.stroke();
          fxCtx.restore();
        }
      }

      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(step);
      }
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [injectSplash, theme, triggerShatter]);

  const handlePointerMoveOrEnter = (
    clientX: number,
    clientY: number,
    currentTarget: HTMLElement,
    isEnter: boolean
  ) => {
    const rect = currentTarget.getBoundingClientRect();
    const normX = Math.max(0.04, Math.min(0.96, (clientX - rect.left) / rect.width));
    const normY = Math.max(0.08, Math.min(0.92, (clientY - rect.top) / rect.height));
    const now = performance.now();

    targetTiltRef.current = {
      rx: (0.5 - normY) * 7,
      ry: (normX - 0.5) * 7,
      glx: 0.54 + normX * 0.28,
      gly: 0.36 + normY * 0.2,
    };

    if (isEnter) {
      injectSplash(normX, normY, 7.5, true, false);
      lastPointerRef.current = { x: normX, y: normY, time: now };
      return;
    }

    const prev = lastPointerRef.current;
    if (prev) {
      const dt = Math.max(8, now - prev.time);
      const speed = Math.hypot(normX - prev.x, normY - prev.y) / dt;
      const impulse = Math.max(2.4, Math.min(12.5, speed * 920));
      const dir = normY >= prev.y ? 1 : -1;
      injectSplash(normX, normY, dir * impulse, speed > 0.004, false);
    } else {
      injectSplash(normX, normY, 6, true, false);
    }
    lastPointerRef.current = { x: normX, y: normY, time: now };
  };

  const handlePointerTap = (
    clientX: number,
    clientY: number,
    currentTarget: HTMLElement
  ) => {
    const rect = currentTarget.getBoundingClientRect();
    const normX = Math.max(0.06, Math.min(0.94, (clientX - rect.left) / rect.width));
    const normY = Math.max(0.1, Math.min(0.9, (clientY - rect.top) / rect.height));
    const now = performance.now();

    activeRef.current = true;
    setActive(true);
    holdingRef.current = { down: true, since: now, x: normX, y: normY };
    lastPointerRef.current = { x: normX, y: normY, time: now };

    targetTiltRef.current = {
      rx: (0.5 - normY) * 9,
      ry: (normX - 0.5) * 9,
      glx: 0.52 + normX * 0.32,
      gly: 0.34 + normY * 0.22,
    };

    // Once shattered, stay broken & drained until the page is refreshed
    if (phaseRef.current.state === "shattered") {
      shakeRef.current = 2.4;
      return;
    }

    if (phaseRef.current.state !== "intact") return;

    lastTapTimeRef.current = now;
    tapCountRef.current += 1;
    injectSplash(normX, normY, 14.5, true, tapCountRef.current > CRACK_TAP_THRESHOLD);

    // First 4 taps only stir the water without cracking the glass
    if (tapCountRef.current <= CRACK_TAP_THRESHOLD) {
      shakeRef.current = 1.6;
      return;
    }

    const nextStress = Math.min(100, stressRef.current + 22);
    stressRef.current = nextStress;
    shakeRef.current = 3 + (nextStress / 100) * 5.5;

    cracksRef.current.push(
      ...createCrackTree(normX * 280, normY * 280, 280, nextStress)
    );
    if (cracksRef.current.length > 42) {
      cracksRef.current = cracksRef.current.slice(-42);
    }

    if (nextStress >= 100) {
      triggerShatter(normX, normY);
    }
  };

  const statusText =
    orbPhase === "shattered"
      ? "Glass broken · Refresh page to refill"
      : crackStage >= 2
        ? "Cracks spreading — tap again to break"
        : crackStage === 1
          ? "Hairline crack formed — keep tapping"
          : "Hover to stir · Tap glass to crack";

  const displayedBadge = orbPhase === "shattered" ? "Drained · 0%" : timeBadge;

  return (
    <div className="wabi-orb-stage">
      <div
        ref={shellRef}
        aria-label={`Interactive liquid sphere (${displayedBadge || "time-aligned"}) — hover to stir water, or tap repeatedly to crack and break glass`}
        className={`wabi-orb-shell${active ? " is-active" : ""}${crackStage > 0 ? " is-cracking" : ""}${orbPhase === "shattered" ? " is-shattered" : ""}`}
        onPointerCancel={() => {
          holdingRef.current.down = false;
        }}
        onPointerDown={(e) => {
          handlePointerTap(e.clientX, e.clientY, e.currentTarget);
        }}
        onPointerEnter={(e) => {
          activeRef.current = true;
          setActive(true);
          handlePointerMoveOrEnter(e.clientX, e.clientY, e.currentTarget, true);
        }}
        onPointerLeave={() => {
          activeRef.current = false;
          setActive(false);
          holdingRef.current.down = false;
          lastPointerRef.current = null;
          targetTiltRef.current = { rx: 0, ry: 0, glx: 0.68, gly: 0.46 };
        }}
        onPointerMove={(e) => {
          if (holdingRef.current.down) {
            const rect = e.currentTarget.getBoundingClientRect();
            holdingRef.current.x = Math.max(0.06, Math.min(0.94, (e.clientX - rect.left) / rect.width));
            holdingRef.current.y = Math.max(0.1, Math.min(0.9, (e.clientY - rect.top) / rect.height));
          }
          handlePointerMoveOrEnter(e.clientX, e.clientY, e.currentTarget, false);
        }}
        onPointerUp={() => {
          holdingRef.current.down = false;
        }}
        role="img"
      >
        <div className="wabi-orb-halo" />
        <canvas ref={canvasRef} className="wabi-orb-canvas" />
        <canvas ref={fxCanvasRef} aria-hidden="true" className="wabi-orb-fx-canvas" />
        <div aria-hidden="true" className="wabi-orb-ring" />
        <div aria-hidden="true" className="wabi-orb-crest">
          <span>SFL</span>
        </div>
      </div>
      <div className="wabi-orb-caption">
        <span>{statusText}</span>
        {displayedBadge ? <span className="wabi-orb-time-pill">{displayedBadge}</span> : null}
      </div>
    </div>
  );
}
