"use client";

import { usePathname } from "next/navigation";
import Galaxy from "@/components/react-bits/Galaxy";
import { useTheme } from "@/components/theme/theme-provider";

export function RouteBackground() {
  const pathname = usePathname();
  const { theme } = useTheme();
  const isAuctionBidPage = pathname === "/auction" || Boolean(pathname?.startsWith("/auction/"));

  if (isAuctionBidPage) {
    return (
      <div className="aurora-bid-layer" aria-hidden="true">
        <div className="aurora-bid-blob aurora-bid-blob--gold" />
        <div className="aurora-bid-blob aurora-bid-blob--sky" />
        <div className="aurora-bid-blob aurora-bid-blob--teal" />
        <div className="aurora-bid-vignette" />
      </div>
    );
  }

  // The starfield draws dark stars with dark glows on a light page; the light theme has its
  // own daylight background instead (globals.css .daylight-layer).
  if (theme === "light") return <div className="daylight-layer" aria-hidden="true" />;

  return (
    <Galaxy
      className="galaxy-backdrop-layer"
      dpr={1}
      layers={2}
      density={0.75}
      glowIntensity={0.28}
      flareIntensity={0.85}
      twinkleIntensity={0.2}
      starSpeed={0.35}
      speed={0.5}
      rotationSpeed={0.04}
      mouseInteraction={false}
      mouseRepulsion={false}
      clickWarp={false}
      intro={false}
      transparent
      starColors={["#ffffff", "#fde68a", "#bae6fd", "#f5b841"]}
    />
  );
}
