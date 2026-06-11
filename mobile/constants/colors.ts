/**
 * Brand palette — sourced from the canonical brand token file
 * `packages/shared/brand.ts` (the source of truth, mirrored to web
 * `lib/brand.ts`; visual spec /logo/brand-sheet.html). Never hardcode a hex
 * in a screen or component —
 * add a semantic token here (and mirror it in mobile/tailwind.config.js,
 * which cannot require TS and carries the same values as literals).
 *
 * THEMING: the exported `colors` object is theme-DYNAMIC — its properties
 * are getters that resolve against the active theme (light or near-neutral
 * ink dark), switched by ThemeProvider (contexts/ThemeContext.tsx). Reading
 * `colors.x` at render time therefore returns the current theme's value.
 * Do NOT snapshot `colors.x` into a module-level constant — that freezes the
 * light value; read it inside the component render instead.
 */

import {
  brand as sharedBrand,
  lightTokens,
  darkTokens,
} from "@compound/shared";

export { sharedBrand as brandTokens, lightTokens, darkTokens };

/** Brand primitives (theme-independent). Legacy aliases (pre-2026-06-11
 *  names) map onto the new palette: green→evergreen, gold→gold, cream→paper,
 *  black→ink, greenLight→offwhite. */
export const brand = {
  green: sharedBrand.evergreen,
  gold: sharedBrand.gold,
  cream: sharedBrand.paper,
  black: sharedBrand.ink,
  greenLight: sharedBrand.offwhite,
  // New-palette primitives
  evergreen: sharedBrand.evergreen,
  pine: sharedBrand.pine,
  goldLight: sharedBrand.goldLight,
  goldDeep: sharedBrand.goldDeep,
  mint: sharedBrand.mint,
  ink: sharedBrand.ink,
  sage: sharedBrand.sage,
  paper: sharedBrand.paper,
  offwhite: sharedBrand.offwhite,
} as const;

export const colorsLight = {
  ...brand,
  background: lightTokens.bgPage,
  foreground: lightTokens.textPrimary,
  primary: lightTokens.brandPrimary,
  accent: lightTokens.brandAccent,
  surface: lightTokens.bgCard,
  muted: lightTokens.bgSecondary,
  mutedForeground: lightTokens.textSecondary,
  border: lightTokens.borderPrimary,
  danger: lightTokens.budgetOver,
  /** Gold-deep — flat gold fails 4.5:1 as text on light surfaces. */
  warning: lightTokens.textWarning,
  success: lightTokens.textSuccess,
  /** Text/icons rendered on a primary/danger-filled control. */
  onPrimary: lightTokens.textOnBrand,
  /** Gold-tint wash behind warning callouts. */
  warningSurface: lightTokens.budgetWarningBg,
  /** Danger at ~8% alpha — wash behind destructive/reauth callouts. */
  dangerSurface: "#C0392B14",
  /** Modal/backdrop scrim — ink at ~60% alpha. */
  backdrop: "#11281F99",
  /** Card shadow color (ink; opacity set per-shadow). */
  shadow: sharedBrand.ink,
  /** Android ripple — evergreen at ~13% alpha. */
  ripple: "#0E5A4122",
  /** Fallback tint when a category has no color (sage). */
  categoryFallback: sharedBrand.sage,
} as const;

/** Dark-mode counterpart — near-neutral INK surfaces (#0E1512 page,
 *  #151F1B cards; faint green undertone, NOT all-green). Brand greens
 *  (pine/mint) and gold are ACCENTS that pop against these surfaces;
 *  primary interactive is pine/mint (evergreen fails 4.5:1 on ink). */
export const colorsDark: Record<ColorToken, string> = {
  ...brand,
  background: darkTokens.bgPage,
  foreground: darkTokens.textPrimary,
  primary: darkTokens.btnPrimaryBg,
  accent: darkTokens.brandAccent,
  surface: darkTokens.bgCard,
  /** Skeleton base / progress tracks / muted washes — must sit LIGHTER than
   *  the card surface (#151F1B) so it stays visible on cards (ink700). */
  muted: darkTokens.bgSkeleton,
  mutedForeground: darkTokens.textSecondary,
  border: darkTokens.borderPrimary,
  danger: darkTokens.budgetOver,
  warning: darkTokens.textWarning,
  success: darkTokens.textSuccess,
  onPrimary: darkTokens.textOnBrand,
  warningSurface: darkTokens.budgetWarningBg,
  dangerSurface: darkTokens.budgetOverBg,
  backdrop: darkTokens.bgOverlay,
  shadow: sharedBrand.black,
  ripple: "rgba(95, 199, 155, 0.13)",
  categoryFallback: darkTokens.textTertiary,
};

export type ColorToken = keyof typeof colorsLight;

let active: Record<ColorToken, string> = colorsLight;

/** Called by ThemeProvider only — flips the token set the dynamic `colors`
 *  object resolves against. */
export function setActiveColorTheme(theme: "light" | "dark"): void {
  active = theme === "dark" ? colorsDark : colorsLight;
}

/** Theme-dynamic token object — see file header. Property reads resolve
 *  against the active theme at access time. */
export const colors: Record<ColorToken, string> = (() => {
  const dynamic = {} as Record<ColorToken, string>;
  for (const key of Object.keys(colorsLight) as ColorToken[]) {
    Object.defineProperty(dynamic, key, {
      enumerable: true,
      get: () => active[key],
    });
  }
  return dynamic;
})();
