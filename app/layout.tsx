import type { ReactNode } from "react";
import type { Metadata } from "next";
import { Plus_Jakarta_Sans, Inter, Roboto_Mono } from "next/font/google";
import IntroSplashWrapper from "@/components/intro-splash-wrapper";
import AiLauncher from "@/components/ai/ai-launcher";
import { AppSidebar } from "@/components/sidebar/app-sidebar";
import { ThemeProvider } from "@/components/theme/theme-provider";
import { RouteBackground } from "@/components/route-background";
import ClickSpark from "@/components/react-bits/ClickSpark/ClickSpark";
import { getSessionUser } from "@/lib/server/auth";

import "./globals.css";

// No `weight` list: for static weights Google returns URLs without a file
// extension, and next/font then fails the build. The variable font covers them.
const displayFont = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-display",
});

const bodyFont = Inter({
  subsets: ["latin"],
  variable: "--font-body",
});

const monoFont = Roboto_Mono({
  subsets: ["latin"],
  preload: false, // only a few codes and labels use it
  variable: "--font-mono",
});

const base =
  process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") ??
  "https://sfl.vercel.app";

const SITE_NAME = "SFL Fantasy League";
const SITE_DESCRIPTION =
  "SFL is a live fantasy IPL auction game where you build your IPL squad by bidding on real players. Create private auction rooms, manage your purse, draft your team, and track results — all in real time.";
const OG_IMAGE = `${base}/images/sfl-512.png`;

export const metadata: Metadata = {
  metadataBase: new URL(base),

  title: {
    default: "SFL | Fantasy IPL Auction",
    template: "%s | SFL Fantasy IPL",
  },
  description: SITE_DESCRIPTION,
  keywords: [
    "fantasy IPL",
    "IPL auction game",
    "fantasy cricket auction",
    "live IPL auction",
    "IPL fantasy league",
    "build IPL team online",
    "IPL player bidding game",
    "fantasy cricket team builder",
    "IPL 2026 fantasy",
    "SFL Fantasy League",
    "SFL auction",
    "online cricket auction",
  ],

  alternates: {
    canonical: base,
  },

  openGraph: {
    type: "website",
    locale: "en_IN",
    url: base,
    siteName: SITE_NAME,
    title: "SFL — Live Fantasy IPL Auction Game",
    description: SITE_DESCRIPTION,
    images: [
      {
        url: OG_IMAGE,
        width: 512,
        height: 512,
        alt: "SFL Fantasy League logo",
      },
    ],
  },

  twitter: {
    card: "summary_large_image",
    title: "SFL — Live Fantasy IPL Auction Game",
    description: SITE_DESCRIPTION,
    images: [OG_IMAGE],
  },

  icons: {
    icon: [{ url: "/favicon.ico", sizes: "any" }],
    shortcut: "/favicon.ico",
    apple: "/images/apple-touch-icon.png",
  },

  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-video-preview": -1,
      "max-image-preview": "large",
      "max-snippet": -1,
    },
  },
};

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebApplication",
      "@id": `${base}/#webapp`,
      name: SITE_NAME,
      url: base,
      description: SITE_DESCRIPTION,
      applicationCategory: "GameApplication",
      applicationSubCategory: "SportsGame",
      operatingSystem: "Web",
      browserRequirements: "Requires JavaScript. Requires a modern browser.",
      offers: {
        "@type": "Offer",
        price: "0",
        priceCurrency: "INR",
      },
      featureList: [
        "Live real-time IPL player auction",
        "Private auction rooms with unique codes",
        "Purse management and squad building",
        "Live bid tracking and team results",
        "Fantasy IPL team creation",
      ],
      screenshot: OG_IMAGE,
      inLanguage: "en",
    },
    {
      "@type": "Organization",
      "@id": `${base}/#org`,
      name: "SFL Fantasy League",
      alternateName: "SFL",
      url: base,
      logo: {
        "@type": "ImageObject",
        url: OG_IMAGE,
      },
    },
    {
      "@type": "FAQPage",
      "@id": `${base}/#faq`,
      mainEntity: [
        {
          "@type": "Question",
          name: "What is SFL Fantasy League?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "SFL (SFL Fantasy League) is a live fantasy IPL auction game where participants create private rooms, bid on IPL players, build squads within a purse limit, and compete based on real match performance.",
          },
        },
        {
          "@type": "Question",
          name: "How does the fantasy IPL auction work on SFL?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "The admin creates an auction room and uploads a player list. Each participant is assigned a team with a purse. Players are auctioned one by one in real time — participants place bids, the highest bidder wins the player, and the purse is deducted accordingly.",
          },
        },
        {
          "@type": "Question",
          name: "Is SFL free to use?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "Yes, SFL is free to use. Create an account, join or create a room, and start your fantasy IPL auction at no cost.",
          },
        },
        {
          "@type": "Question",
          name: "Can I play fantasy IPL with friends on SFL?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "Yes. SFL is designed for private group play. The room admin shares a unique room code with friends, who join and participate in the live auction together.",
          },
        },
        {
          "@type": "Question",
          name: "Which IPL players can I bid on?",
          acceptedAnswer: {
            "@type": "Answer",
            text: "SFL supports live IPL 2026 player data. The room admin can upload a full player list including batters, bowlers, all-rounders, and wicket-keepers from all IPL franchises.",
          },
        },
      ],
    },
  ],
};

export default async function RootLayout({
  children,
}: {
  children: ReactNode;
}) {
  // Fetch user on the server so the sidebar has profile data on first render.
  // Never throws — returns null when Supabase isn't configured or user is logged out.
  const user = await getSessionUser().catch(() => null);

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta name="sfl-server-time" content={Date.now().toString()} />
        <script
          dangerouslySetInnerHTML={{
            __html:
              'try{var t=localStorage.getItem("sfl-theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t;}catch(e){}',
          }}
        />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
      </head>
      <body className={`${displayFont.variable} ${bodyFont.variable} ${monoFont.variable}`}>
        <ThemeProvider>
          <RouteBackground />
          <ClickSpark
            sparkColor={["#7dd3fc", "#fde68a"]}
            shape="dot"
            sparkSize={2.2}
            sparkRadius={13}
            sparkCount={4}
            duration={340}
            easing="ease-out"
            glow={0.35}
            ring
            layer="front"
            style={{ height: "auto", minHeight: "100vh" }}
          >
            <div className="site-content-layer">
              <a href="#main-content" className="skip-to-main">Skip to main content</a>
              <IntroSplashWrapper />
              <AppSidebar user={user} />

              {children}

              <AiLauncher />
            </div>
          </ClickSpark>
        </ThemeProvider>
      </body>
    </html>
  );
}
