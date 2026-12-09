"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

export type ThemeMode = "dark" | "light";

const THEME_STORAGE_KEY = "sfl-theme";
const VIDEO_PLAYBACK_RATE = 1.55;
const VIDEO_CROSSOVER_TIME_S = 3.2;
const VIDEO_INITIAL_VOLUME = 0.9;
const EXIT_FADE_MS = 420;
const SKIP_FADE_MS = 180;
const FALLBACK_SWAP_MS = 2350;
const HARD_FINISH_MS = 7600;

interface ThemeContextValue {
  theme: ThemeMode;
  isTransitioning: boolean;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: "dark",
  isTransitioning: false,
  toggleTheme: () => {},
});

export function useTheme() {
  return useContext(ThemeContext);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<ThemeMode>("dark");
  const [transitionTarget, setTransitionTarget] = useState<ThemeMode | null>(null);
  const [isReady, setIsReady] = useState(false);
  const [isExiting, setIsExiting] = useState(false);
  const [isSkipping, setIsSkipping] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const activeTargetRef = useRef<ThemeMode | null>(null);
  const swappedRef = useRef(false);
  const exitingRef = useRef(false);
  const timersRef = useRef<number[]>([]);
  const audioFadeRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
    if (audioFadeRef.current !== null) {
      window.clearInterval(audioFadeRef.current);
      audioFadeRef.current = null;
    }
  }, []);

  const commitTheme = useCallback((next: ThemeMode) => {
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
  }, []);

  const triggerSwap = useCallback(() => {
    if (swappedRef.current) return;
    const next = activeTargetRef.current;
    if (!next) return;
    swappedRef.current = true;
    commitTheme(next);
  }, [commitTheme]);

  const cleanupVideo = useCallback(() => {
    clearTimers();
    activeTargetRef.current = null;
    const video = videoRef.current;
    if (video) {
      video.pause();
      video.removeAttribute("src");
      video.load();
      video.volume = VIDEO_INITIAL_VOLUME;
      video.muted = false;
    }
    setTransitionTarget(null);
    setIsReady(false);
    setIsExiting(false);
    setIsSkipping(false);
  }, [clearTimers]);

  const beginExit = useCallback(
    (immediateSkip = false) => {
      if (exitingRef.current || !activeTargetRef.current) return;
      exitingRef.current = true;
      clearTimers();
      triggerSwap();
      if (immediateSkip) {
        setIsSkipping(true);
      }
      setIsExiting(true);

      const fadeMs = immediateSkip ? SKIP_FADE_MS : EXIT_FADE_MS;
      const video = videoRef.current;
      if (video && !video.muted && video.volume > 0) {
        const startVol = video.volume;
        const steps = immediateSkip ? 6 : 10;
        let step = 0;
        audioFadeRef.current = window.setInterval(() => {
          step += 1;
          const ratio = Math.max(0, 1 - step / steps);
          if (videoRef.current) {
            videoRef.current.volume = Number((startVol * ratio).toFixed(3));
          }
          if (step >= steps && audioFadeRef.current !== null) {
            window.clearInterval(audioFadeRef.current);
            audioFadeRef.current = null;
          }
        }, Math.max(16, Math.floor((fadeMs - 24) / steps)));
      }

      const doneId = window.setTimeout(cleanupVideo, fadeMs);
      timersRef.current.push(doneId);
    },
    [cleanupVideo, clearTimers, triggerSwap]
  );

  const skipTransition = useCallback(() => {
    if (!activeTargetRef.current || exitingRef.current) return;
    beginExit(true);
  }, [beginExit]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      const initial: ThemeMode = saved === "light" ? "light" : "dark";
      setTheme(initial);
      document.documentElement.dataset.theme = initial;
    } catch {
      document.documentElement.dataset.theme = "dark";
    }
    return () => {
      clearTimers();
    };
  }, [clearTimers]);

  useEffect(() => {
    if (!transitionTarget) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        skipTransition();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [skipTransition, transitionTarget]);

  const toggleTheme = useCallback(() => {
    if (activeTargetRef.current) return;
    const next: ThemeMode = theme === "dark" ? "light" : "dark";

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (reducedMotion) {
      commitTheme(next);
      return;
    }

    clearTimers();
    activeTargetRef.current = next;
    swappedRef.current = false;
    exitingRef.current = false;
    setIsReady(false);
    setIsExiting(false);
    setIsSkipping(false);
    setTransitionTarget(next);

    // Start unmuted playback synchronously inside the click handler so desktop and
    // mobile browsers (including iOS Safari) allow the dragon audio track.
    const video = videoRef.current;
    if (video) {
      video.src =
        next === "light" ? "/videos/dark_to_light.mp4" : "/videos/light_to_dark.mp4";
      video.muted = false;
      video.volume = VIDEO_INITIAL_VOLUME;
      video.defaultPlaybackRate = VIDEO_PLAYBACK_RATE;
      video.playbackRate = VIDEO_PLAYBACK_RATE;

      const playPromise = video.play();
      if (playPromise !== undefined) {
        playPromise.catch(() => {
          if (!videoRef.current) return;
          videoRef.current.muted = true;
          videoRef.current.play().catch(() => {
            triggerSwap();
            const fallbackExit = window.setTimeout(() => beginExit(true), 240);
            timersRef.current.push(fallbackExit);
          });
        });
      }
    }

    const fallbackSwap = window.setTimeout(triggerSwap, FALLBACK_SWAP_MS);
    const hardFinish = window.setTimeout(() => beginExit(false), HARD_FINISH_MS);
    timersRef.current.push(fallbackSwap, hardFinish);
  }, [beginExit, clearTimers, commitTheme, theme, triggerSwap]);

  const handleLoadedMetadata = () => {
    const video = videoRef.current;
    if (!video) return;
    video.playbackRate = VIDEO_PLAYBACK_RATE;
  };

  const handleCanPlay = () => {
    const video = videoRef.current;
    if (video) {
      video.playbackRate = VIDEO_PLAYBACK_RATE;
    }
    setIsReady(true);
  };

  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video || !activeTargetRef.current || exitingRef.current) return;
    if (!swappedRef.current && video.currentTime >= VIDEO_CROSSOVER_TIME_S) {
      triggerSwap();
    }
    if (
      Number.isFinite(video.duration) &&
      video.duration > 1 &&
      video.currentTime >= video.duration - 0.7
    ) {
      beginExit(false);
    }
  };

  const handleMediaEndOrError = () => {
    if (!activeTargetRef.current) return;
    beginExit(false);
  };

  const overlayClass = transitionTarget
    ? `wabi-video-overlay ${transitionTarget === "light" ? "to-light" : "to-dark"}${isReady ? " is-ready" : ""}${isExiting ? " is-exiting" : ""}${isSkipping ? " is-skipping" : ""}`
    : "wabi-video-overlay is-idle";

  return (
    <ThemeContext.Provider
      value={{
        theme,
        isTransitioning: transitionTarget !== null,
        toggleTheme,
      }}
    >
      {children}
      <div
        aria-hidden="true"
        className={overlayClass}
        onClick={skipTransition}
      >
        <video
          ref={videoRef}
          className="wabi-transition-video"
          disablePictureInPicture
          playsInline
          preload="none"
          onCanPlay={handleCanPlay}
          onEnded={handleMediaEndOrError}
          onError={handleMediaEndOrError}
          onLoadedMetadata={handleLoadedMetadata}
          onPlaying={() => setIsReady(true)}
          onTimeUpdate={handleTimeUpdate}
        />
        <div className="wabi-video-vignette" />
      </div>
    </ThemeContext.Provider>
  );
}
