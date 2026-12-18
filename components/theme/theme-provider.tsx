"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

export type ThemeMode = "dark" | "light";

const THEME_STORAGE_KEY = "sfl-theme";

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

/**
 * Dark and light theme. The switch is instant. It used to play a full-screen dragon video
 * with sound; that was removed on request (2026-12-18). A cross-fade (View Transitions) was
 * tried instead: it captured the whole page with the WebGL starfield first, so the switch
 * waited about 0.6 s and the button stayed locked for about 2 s.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<ThemeMode>("dark");

  const commitTheme = useCallback((next: ThemeMode) => {
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      const initial: ThemeMode = saved === "light" ? "light" : "dark";
      setTheme(initial);
      document.documentElement.dataset.theme = initial;
    } catch {
      document.documentElement.dataset.theme = "dark";
    }
  }, []);

  const toggleTheme = useCallback(() => commitTheme(theme === "dark" ? "light" : "dark"), [commitTheme, theme]);

  return <ThemeContext.Provider value={{ theme, isTransitioning: false, toggleTheme }}>{children}</ThemeContext.Provider>;
}
