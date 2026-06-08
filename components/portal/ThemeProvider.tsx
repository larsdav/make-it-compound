"use client";

import { createContext, useContext, useEffect, useState } from "react";

export type Theme = "light" | "dark" | "system";

interface ThemeCtx {
  theme: Theme;
  resolvedTheme: "light" | "dark";
  setTheme: (t: Theme) => void;
  toggle: () => void; // legacy: cycles light → dark → system
}

const ThemeContext = createContext<ThemeCtx>({
  theme: "system",
  resolvedTheme: "light",
  setTheme: () => {},
  toggle: () => {},
});

function getResolved(theme: Theme): "light" | "dark" {
  if (theme === "system") {
    if (typeof window === "undefined") return "light";
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return theme;
}

function readStoredTheme(): Theme {
  if (typeof window === "undefined") return "system";
  return (localStorage.getItem("mic-theme") as Theme | null) ?? "system";
}

// Writes the theme value to a non-HttpOnly cookie so the server can read it
// in middleware and render the correct `dark` class server-side, eliminating
// the flash that the old pre-paint inline script prevented.
function writeCookie(value: Theme) {
  if (typeof document === "undefined") return;
  const maxAge = 60 * 60 * 24 * 365; // 1 year
  document.cookie = `mic-theme=${value}; path=/; max-age=${maxAge}; SameSite=Lax`;
}

export function ThemeProvider({
  children,
  initialTheme,
}: {
  children: React.ReactNode;
  // Server-resolved theme from the mic-theme cookie, stamped via middleware
  // into the x-mic-theme header and read by the portal layout. When present
  // it seeds the initial state so React hydrates with the correct value
  // without needing a client-side localStorage read on first render.
  initialTheme?: Theme;
}) {
  const [theme, setThemeState] = useState<Theme>(() => {
    // SSR: trust the server-provided value (derived from the cookie).
    // CSR (no initialTheme): fall back to localStorage.
    return initialTheme ?? readStoredTheme();
  });
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">(() =>
    getResolved(initialTheme ?? (typeof window === "undefined" ? "system" : readStoredTheme()))
  );

  useEffect(() => {
    document.documentElement.classList.toggle("dark", resolvedTheme === "dark");
  }, [resolvedTheme]);

  useEffect(() => {
    // Listen for OS preference changes when in system mode
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    function handleOsChange() {
      const current = (localStorage.getItem("mic-theme") as Theme | null) ?? "system";
      if (current === "system") {
        const r = mq.matches ? "dark" : "light";
        setResolvedTheme(r);
        document.documentElement.classList.toggle("dark", r === "dark");
      }
    }
    mq.addEventListener("change", handleOsChange);
    return () => mq.removeEventListener("change", handleOsChange);
  }, []);

  function setTheme(t: Theme) {
    const resolved = getResolved(t);
    localStorage.setItem("mic-theme", t);
    writeCookie(t);
    setThemeState(t);
    setResolvedTheme(resolved);
    document.documentElement.classList.toggle("dark", resolved === "dark");
  }

  function toggle() {
    setTheme(theme === "light" ? "dark" : theme === "dark" ? "system" : "light");
  }

  return (
    <ThemeContext.Provider value={{ theme, resolvedTheme, setTheme, toggle }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
