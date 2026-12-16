"use client";

import { motion, useReducedMotion } from "framer-motion";

import { ActionLink } from "@/components/ui/action-link";
import { SiteLogo } from "@/components/site-logo";
import { HomeLiquidSphere } from "@/components/home-liquid-sphere";
import ShinyText from "@/components/react-bits/ShinyText";
import Magnet from "@/components/react-bits/Magnet/Magnet";
import { fadeUp, staggerContainer, spring } from "@/lib/animations";

const HIGHLIGHTS = [
  { index: "01", label: "Live Auction Rooms" },
  { index: "02", label: "Squad & Purse Strategy" },
  { index: "03", label: "Real-Time Match Scoring" },
];

export function HomeHero() {
  const reduced = useReducedMotion();

  return (
    <main className="shell home-shell">
      <motion.div
        className="nav home-nav"
        initial={reduced ? undefined : { opacity: 0, y: -10 }}
        animate={reduced ? undefined : { opacity: 1, y: 0 }}
        transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
      >
        <div className="brand">
          <SiteLogo suffix="Fantasy IPL" />
        </div>
        <div className="button-row home-nav-actions">
          <Magnet magnetStrength={4} padding={26} scale={1.03}>
            <motion.div whileHover={reduced ? undefined : { scale: 1.02 }} whileTap={reduced ? undefined : { scale: 0.96 }} transition={spring.snappy}>
              <ActionLink className="button ghost" href="/login" pendingLabel="Opening…">
                Sign in
              </ActionLink>
            </motion.div>
          </Magnet>
          <Magnet magnetStrength={4} padding={26} scale={1.03}>
            <motion.div whileHover={reduced ? undefined : { scale: 1.02 }} whileTap={reduced ? undefined : { scale: 0.96 }} transition={spring.snappy}>
              <ActionLink className="button ghost" href="/signup" pendingLabel="Opening…">
                Create account
              </ActionLink>
            </motion.div>
          </Magnet>
          <Magnet magnetStrength={3.5} padding={32} scale={1.04}>
            <motion.div whileHover={reduced ? undefined : { scale: 1.02, y: -1 }} whileTap={reduced ? undefined : { scale: 0.96 }} transition={spring.snappy}>
              <ActionLink className="button" href="/lobby" pendingLabel="Opening…">
                Open lobby
              </ActionLink>
            </motion.div>
          </Magnet>
        </div>
      </motion.div>

      <motion.section
        className="hero hero-home"
        variants={reduced ? undefined : staggerContainer(0.08, 0.06)}
        initial={reduced ? undefined : "hidden"}
        animate={reduced ? undefined : "visible"}
      >
        {/* Meta header row */}
        <motion.div className="hero-meta-row" variants={reduced ? undefined : fadeUp}>
          <div className="hero-eyebrow-group">
            <span className="eyebrow">Fantasy IPL Auction Game</span>
          </div>
          <div className="hero-badge-group">
            <span className="season-badge-pill">
              <ShinyText
                text="Season 2027 · Real-time auction house"
                speed={3.2}
                color="rgba(255, 255, 255, 0.88)"
                shineColor="#fde68a"
              />
            </span>
          </div>
        </motion.div>

        {/* Balanced desktop split / centered mobile stage */}
        <div className="hero-stage">
          <div className="hero-copy">
            <motion.h1 variants={reduced ? undefined : fadeUp}>
              Build your fantasy IPL team through live player auctions.
            </motion.h1>
            <motion.p className="subtle hero-lead" variants={reduced ? undefined : fadeUp}>
              SFL Fantasy League — private rooms, real-time bidding, and live IPL match scoring.
            </motion.p>

            <motion.div className="hero-highlights" variants={reduced ? undefined : fadeUp}>
              {HIGHLIGHTS.map(({ index, label }) => (
                <div key={index} className="hero-highlight-chip">
                  <span className="hero-highlight-idx">{index}</span>
                  <span>{label}</span>
                </div>
              ))}
            </motion.div>
          </div>

          <motion.div className="hero-orb-col" variants={reduced ? undefined : fadeUp}>
            <HomeLiquidSphere />
          </motion.div>
        </div>
      </motion.section>
    </main>
  );
}
