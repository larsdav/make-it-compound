/**
 * App-wide theming. Dark mode is the near-neutral INK surface scale (faint
 * green undertone — NOT all-green): surfaces are ink (#0E1512 page, #151F1B
 * cards) and the brand greens/gold act as accents on them. See
 * packages/shared/brand.ts darkTokens.
 *
 * Three mechanisms flip together when the theme changes:
 *   1. `setActiveColorTheme()` — repoints the dynamic `colors` object every
 *      component reads at render time (constants/colors.ts).
 *   2. NativeWind `vars()` on the root View — the semantic Tailwind classes
 *      (bg-background, text-foreground, bg-surface, border-border, …) are
 *      defined as var() references in mobile/tailwind.config.js and
 *      re-resolve live.
 *   3. Context value — consumers (StatusBar, keyboardAppearance, the settings
 *      appearance picker) re-render via useTheme()/useColors().
 *
 * Preference: "system" (default — follows the device theme), "light", or
 * "dark"; persisted in expo-secure-store so it survives app restarts.
 */

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { View, useColorScheme as useSystemColorScheme } from "react-native";
import { vars } from "nativewind";
import * as SecureStore from "expo-secure-store";
import {
  colorsDark,
  colorsLight,
  setActiveColorTheme,
} from "../constants/colors";

export type ThemeMode = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "mic-theme-mode";

interface ThemeContextValue {
  /** The user's stored preference (may be "system"). */
  mode: ThemeMode;
  /** What is actually rendering right now. */
  resolved: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function themeVarsFor(resolved: ResolvedTheme) {
  const c = resolved === "dark" ? colorsDark : colorsLight;
  return vars({
    "--color-background": c.background,
    "--color-foreground": c.foreground,
    "--color-primary": c.primary,
    "--color-accent": c.accent,
    "--color-surface": c.surface,
    "--color-muted": c.muted,
    "--color-muted-foreground": c.mutedForeground,
    "--color-border": c.border,
    "--color-danger": c.danger,
    "--color-warning": c.warning,
    "--color-success": c.success,
  });
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const system = useSystemColorScheme();
  const [mode, setModeState] = useState<ThemeMode>("system");

  // Hydrate the persisted preference once on mount.
  useEffect(() => {
    void SecureStore.getItemAsync(STORAGE_KEY).then((stored) => {
      if (stored === "light" || stored === "dark" || stored === "system") {
        setModeState(stored);
      }
    });
  }, []);

  const resolved: ResolvedTheme =
    mode === "system" ? (system === "dark" ? "dark" : "light") : mode;

  // Repoint the dynamic `colors` object before children render this pass.
  setActiveColorTheme(resolved);

  const setMode = (next: ThemeMode) => {
    setModeState(next);
    void SecureStore.setItemAsync(STORAGE_KEY, next);
  };

  const value = useMemo(() => ({ mode, resolved, setMode }), [mode, resolved]);
  const themeVars = useMemo(() => themeVarsFor(resolved), [resolved]);

  return (
    <ThemeContext.Provider value={value}>
      <View style={[{ flex: 1 }, themeVars]}>{children}</View>
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside ThemeProvider");
  return ctx;
}

/** Theme-resolved token set — preferred over the module-level `colors`
 *  object in components, because consuming the context guarantees a
 *  re-render when the theme flips. */
export function useColors() {
  const { resolved } = useTheme();
  return resolved === "dark" ? colorsDark : colorsLight;
}
