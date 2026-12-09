/**
 * Traditional Wabi-Sabi organic visual motifs.
 * Pure minimalist vector geometry (carved clay seal, kintsugi gold seams & corners,
 * ink-wash pine/vessel/bamboo silhouettes, enso ring, seigaiha ripple arcs, and brush dividers).
 */

export function HankoSeal({
  variant = "crest",
  size = 26,
}: {
  variant?: "crest" | "leaf" | "vessel" | "compass";
  size?: number;
}) {
  return (
    <span
      aria-hidden="true"
      className="wabi-hanko"
      style={{
        width: size,
        height: size,
      }}
    >
      <svg
        fill="none"
        height={Math.round(size * 0.56)}
        viewBox="0 0 24 24"
        width={Math.round(size * 0.56)}
      >
        {variant === "leaf" ? (
          <>
            <path
              d="M5 19C5 11.5 10.5 6 19 5C18 13.5 12.5 19 5 19Z"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="1.8"
            />
            <path
              d="M5 19L14 10"
              stroke="currentColor"
              strokeLinecap="round"
              strokeWidth="1.6"
            />
          </>
        ) : variant === "vessel" ? (
          <>
            <path
              d="M9 5H15L14 8C16.8 9.6 18 12.5 17.5 15.8C17 18.4 15.2 20 13.8 20H10.2C8.8 20 7 18.4 6.5 15.8C6 12.5 7.2 9.6 10 8L9 5Z"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="1.7"
            />
            <path
              d="M11 10L13 13.5L11.5 17.5"
              stroke="#dfc180"
              strokeLinecap="round"
              strokeWidth="1.3"
            />
          </>
        ) : variant === "compass" ? (
          <>
            <circle cx="12" cy="12" r="7.5" stroke="currentColor" strokeDasharray="36 7" strokeLinecap="round" strokeWidth="1.8" />
            <circle cx="12" cy="12" r="2.2" fill="currentColor" />
          </>
        ) : (
          <>
            <circle cx="12" cy="12" r="7.5" stroke="currentColor" strokeDasharray="40 6" strokeLinecap="round" strokeWidth="1.8" />
            <path d="M8.5 15.5L15.5 8.5M12 6.5V17.5" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5" strokeOpacity="0.85" />
          </>
        )}
      </svg>
    </span>
  );
}

export function KintsugiSeam({ className = "" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={`wabi-kintsugi-seam ${className}`.trim()}
      fill="none"
      preserveAspectRatio="none"
      viewBox="0 0 320 24"
    >
      <path
        d="M0 12 L48 11 L66 15 L108 9 L142 14 L196 10 L232 16 L278 11 L320 12"
        stroke="url(#wabi-gold-grad)"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.25"
      />
      <path
        d="M108 9 L121 3 M196 10 L209 19 M66 15 L57 20"
        stroke="url(#wabi-gold-grad)"
        strokeLinecap="round"
        strokeOpacity="0.55"
        strokeWidth="0.9"
      />
      <defs>
        <linearGradient id="wabi-gold-grad" x1="0" x2="320" y1="0" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#c7a663" stopOpacity="0" />
          <stop offset="22%" stopColor="#dfc180" stopOpacity="0.65" />
          <stop offset="55%" stopColor="#c7a663" stopOpacity="0.85" />
          <stop offset="82%" stopColor="#dfc180" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#c7a663" stopOpacity="0" />
        </linearGradient>
      </defs>
    </svg>
  );
}

export function BrushDivider({ className = "" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={`wabi-brush-divider ${className}`.trim()}
      fill="none"
      preserveAspectRatio="none"
      viewBox="0 0 320 10"
    >
      <path
        d="M2 5.5 C46 3.5 96 6.8 158 4.8 C216 3.2 268 6.4 318 4.8"
        stroke="currentColor"
        strokeLinecap="round"
        strokeOpacity="0.18"
        strokeWidth="2.1"
      />
      <path
        d="M118 4.9 C144 4.2 174 5.4 202 4.6"
        stroke="#cf5e32"
        strokeLinecap="round"
        strokeOpacity="0.45"
        strokeWidth="1.6"
      />
    </svg>
  );
}

export function KintsugiCorner({ position = "top-right" }: { position?: "top-right" | "bottom-left" }) {
  const isBottomLeft = position === "bottom-left";
  return (
    <svg
      aria-hidden="true"
      className={`wabi-kintsugi-corner ${isBottomLeft ? "is-bl" : "is-tr"}`}
      fill="none"
      viewBox="0 0 96 96"
    >
      <path
        d="M96 18 L72 24 L56 14 L38 30 L18 28 L4 44"
        stroke="#c7a663"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeOpacity="0.32"
        strokeWidth="1.15"
      />
      <path
        d="M56 14 L60 2 M38 30 L42 46"
        stroke="#dfc180"
        strokeLinecap="round"
        strokeOpacity="0.22"
        strokeWidth="0.9"
      />
    </svg>
  );
}

export function SeigaihaCorner({ position = "bottom-right" }: { position?: "bottom-right" | "bottom-left" }) {
  return (
    <svg
      aria-hidden="true"
      className={`wabi-seigaiha-corner ${position === "bottom-left" ? "is-bl" : "is-br"}`}
      fill="none"
      viewBox="0 0 120 84"
    >
      <circle cx="96" cy="76" r="18" stroke="currentColor" strokeOpacity="0.1" strokeWidth="1" />
      <circle cx="96" cy="76" r="30" stroke="currentColor" strokeOpacity="0.08" strokeWidth="1" />
      <circle cx="96" cy="76" r="42" stroke="currentColor" strokeOpacity="0.06" strokeWidth="1" />
      <circle cx="48" cy="76" r="16" stroke="currentColor" strokeOpacity="0.09" strokeWidth="1" />
      <circle cx="48" cy="76" r="28" stroke="currentColor" strokeOpacity="0.06" strokeWidth="1" />
    </svg>
  );
}

export function EnsoWatermark({ size = 84 }: { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      className="wabi-enso-mark"
      fill="none"
      height={size}
      viewBox="0 0 100 100"
      width={size}
    >
      <path
        d="M78 24 C63 10 38 11 23 26 C8 41 10 68 27 82 C44 95 70 92 84 74 C92 64 93 48 88 37"
        stroke="currentColor"
        strokeLinecap="round"
        strokeOpacity="0.14"
        strokeWidth="5.5"
      />
      <path
        d="M76 23 C62 12 40 13 26 27"
        stroke="#cf5e32"
        strokeLinecap="round"
        strokeOpacity="0.24"
        strokeWidth="2.5"
      />
    </svg>
  );
}

export function StoneAccentDots() {
  return (
    <span aria-hidden="true" className="wabi-stone-dots">
      <span className="dot-lg" />
      <span className="dot-md" />
      <span className="dot-sm" />
    </span>
  );
}

export function SumiLandscapeWatermark({
  variant = "pine",
}: {
  variant?: "pine" | "vessel" | "bamboo" | "mountains";
}) {
  if (variant === "mountains") {
    return (
      <svg
        aria-hidden="true"
        className="wabi-watermark wabi-watermark-mountains"
        fill="none"
        viewBox="0 0 420 180"
      >
        <circle
          cx="340"
          cy="48"
          r="24"
          stroke="#cf5e32"
          strokeDasharray="116 26"
          strokeLinecap="round"
          strokeOpacity="0.22"
          strokeWidth="1.5"
        />
        <path
          d="M0 156 Q68 112 138 134 T286 98 T420 128 L420 180 L0 180 Z"
          fill="currentColor"
          fillOpacity="0.038"
        />
        <path
          d="M0 166 Q94 128 182 146 T348 116 L420 140 L420 180 L0 180 Z"
          fill="currentColor"
          fillOpacity="0.048"
        />
        <path
          d="M20 144 C78 128 124 134 186 120 C236 108 292 106 382 118"
          stroke="currentColor"
          strokeLinecap="round"
          strokeOpacity="0.11"
          strokeWidth="1.15"
        />
      </svg>
    );
  }

  if (variant === "vessel") {
    return (
      <svg
        aria-hidden="true"
        className="wabi-watermark wabi-watermark-vessel"
        fill="none"
        viewBox="0 0 220 260"
      >
        <path
          d="M84 26 C84 20 136 20 136 26 L130 42 C158 58 184 96 180 144 C176 192 148 226 132 238 L88 238 C72 226 44 192 40 144 C36 96 62 58 90 42 Z"
          fill="currentColor"
          fillOpacity="0.045"
          stroke="currentColor"
          strokeOpacity="0.11"
          strokeWidth="1.2"
        />
        <ellipse
          cx="110"
          cy="26"
          fill="none"
          rx="27"
          ry="5"
          stroke="currentColor"
          strokeOpacity="0.14"
          strokeWidth="1.1"
        />
        <path
          d="M92 52 L106 86 L95 118 L119 156 L108 198 L116 232"
          stroke="#c7a663"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeOpacity="0.34"
          strokeWidth="1.1"
        />
        <path
          d="M106 86 L138 98 L164 128 M95 118 L62 138 L46 164 M119 156 L148 168"
          stroke="#c7a663"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeOpacity="0.24"
          strokeWidth="0.9"
        />
      </svg>
    );
  }

  if (variant === "bamboo") {
    return (
      <svg
        aria-hidden="true"
        className="wabi-watermark wabi-watermark-bamboo"
        fill="none"
        viewBox="0 0 180 240"
      >
        {/* Main slanted bamboo stalk with nodes */}
        <path
          d="M128 236 L136 180 M136 175 L142 118 M142 113 L148 56 M148 51 L154 8"
          stroke="currentColor"
          strokeLinecap="round"
          strokeOpacity="0.14"
          strokeWidth="4"
        />
        <path
          d="M132 178 L140 177 M138 116 L146 115 M144 54 L152 53"
          stroke="currentColor"
          strokeLinecap="round"
          strokeOpacity="0.2"
          strokeWidth="2"
        />
        {/* Bamboo leaves */}
        <path
          d="M138 118 C114 106 94 110 78 124 C96 122 118 122 138 118 Z M144 74 C118 58 92 60 72 72 C94 74 118 76 144 74 Z M148 56 C126 36 104 34 86 44 C106 48 126 52 148 56 Z"
          fill="currentColor"
          fillOpacity="0.075"
        />
      </svg>
    );
  }

  return (
    <svg
      aria-hidden="true"
      className="wabi-watermark wabi-watermark-pine"
      fill="none"
      viewBox="0 0 360 220"
    >
      <path
        d="M0 198 Q78 158 156 176 T310 162 L360 174 L360 220 L0 220 Z"
        fill="currentColor"
        fillOpacity="0.04"
      />
      <path
        d="M328 216 C318 168 312 128 322 76 C326 52 336 32 346 14"
        stroke="currentColor"
        strokeLinecap="round"
        strokeOpacity="0.14"
        strokeWidth="4.5"
      />
      <path
        d="M318 106 C284 94 252 96 218 84 M322 64 C288 52 260 56 228 42 M328 38 C302 26 280 28 258 18"
        stroke="currentColor"
        strokeLinecap="round"
        strokeOpacity="0.12"
        strokeWidth="2.4"
      />
      <ellipse cx="222" cy="80" fill="currentColor" fillOpacity="0.055" rx="34" ry="11" />
      <ellipse cx="264" cy="88" fill="currentColor" fillOpacity="0.05" rx="38" ry="12" />
      <ellipse cx="236" cy="40" fill="currentColor" fillOpacity="0.05" rx="32" ry="10" />
      <ellipse cx="278" cy="48" fill="currentColor" fillOpacity="0.045" rx="36" ry="11" />
      <ellipse cx="268" cy="18" fill="currentColor" fillOpacity="0.045" rx="28" ry="9" />
      <circle
        cx="296"
        cy="66"
        r="24"
        stroke="#cf5e32"
        strokeDasharray="118 28"
        strokeLinecap="round"
        strokeOpacity="0.2"
        strokeWidth="1.6"
      />
    </svg>
  );
}
