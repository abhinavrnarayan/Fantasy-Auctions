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

  const isLight = theme === "light";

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
      transparent={false}
      backgroundColor={isLight ? "#eef2fb" : "#05070e"}
      lightMode={isLight}
      starColors={
        isLight
          ? ["#0f172a", "#b45309", "#0369a1", "#334155"]
          : ["#ffffff", "#fde68a", "#bae6fd", "#f5b841"]
      }
    />
  );
}
