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
  /** Evergreen-tint wash behind success/positive callouts (Badge success
   *  variant, InlineAlert success) — mirrors warningSurface's pattern so
   *  success reads as distinctly tinted rather than the same neutral wash
   *  as default/info. */
  successSurface: sharedBrand.evergreenTint10,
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
  /** Mint-tint wash at the same alpha as the dark warningSurface idiom
   *  (mint #5FC79B → rgba). */
  successSurface: "rgba(95, 199, 155, 0.12)",
  backdrop: darkTokens.bgOverlay,
  shadow: sharedBrand.black,
  ripple: "rgba(95, 199, 155, 0.13)",
  categoryFallback: darkTokens.textTertiary,
};

export type ColorToken = keyof typeof colorsLight;

// ── Budget-method palettes (Gap 3, 2026-06-11) ─────────────────────────────
// Mirrors the web Tailwind families the method dashboards use. The
// three-bucket palette (teal = fixed, amber = day-to-day, coral = sinking)
// is the Plan Ahead method's own — never reuse it elsewhere (CLAUDE.md).
// Style-prop only (no NativeWind classes), so no tailwind.config mirror.

export type CustomRamp =
  | "teal" | "amber" | "coral" | "purple" | "pink" | "blue" | "green" | "gray";

const methodColorsLight = {
  /** Plan Ahead three-bucket palette. */
  bucketFixed:    "#14B8A6", // teal-500
  bucketDaytoday: "#F59E0B", // amber-500
  bucketSinking:  "#FB7185", // rose-400 ("coral")
  /** Zero-based / generic pace bars (emerald / amber / rose — web parity). */
  paceOk:   "#10B981",
  paceWarn: "#FBBF24",
  paceOver: "#F43F5E",
  /** 50/30/20 bucket accents (semantic, NOT the three-bucket palette). */
  needs:   lightTokens.brandPrimary,
  wants:   "#F59E0B", // amber-500
  savings: "#0EA5E9", // sky-500
} as const;

const methodColorsDark: Record<keyof typeof methodColorsLight, string> = {
  ...methodColorsLight,
  needs: "#34D399", // emerald-400 — web dark accent (evergreen fails on ink)
};

export type MethodColorToken = keyof typeof methodColorsLight;

/** Interest-paid chart palette — mirrors the web /app/interest KIND_META bar
 *  colors (indigo/sky/rose/amber/gray Tailwind 400s). Style-prop only; same
 *  hues both themes (they sit on cards in both). */
export const interestKindColors: Record<
  "mortgage" | "student" | "credit_card" | "auto" | "other",
  string
> = {
  mortgage:    "#818CF8", // indigo-400
  student:     "#38BDF8", // sky-400
  credit_card: "#FB7185", // rose-400
  auto:        "#FBBF24", // amber-400
  other:       "#9CA3AF", // gray-400
};

/** Custom-method bucket color ramps (server sends the ramp KEY — render via
 *  this map, never a hex from the wire). Same hues both themes. */
export const customRampColors: Record<CustomRamp, string> = {
  teal:   "#14B8A6",
  amber:  "#F59E0B",
  coral:  "#FB7185",
  purple: "#A855F7",
  pink:   "#EC4899",
  blue:   "#0EA5E9",
  green:  "#10B981",
  gray:   sharedBrand.sage,
};

let active: Record<ColorToken, string> = colorsLight;
let activeMethod: Record<MethodColorToken, string> = methodColorsLight;

/** Called by ThemeProvider only — flips the token set the dynamic `colors`
 *  object resolves against. */
export function setActiveColorTheme(theme: "light" | "dark"): void {
  active = theme === "dark" ? colorsDark : colorsLight;
  activeMethod = theme === "dark" ? methodColorsDark : methodColorsLight;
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

/** Theme-dynamic budget-method palette — same getter pattern as `colors`
 *  (read inside render; never snapshot into a module-level constant). */
export const methodColors: Record<MethodColorToken, string> = (() => {
  const dynamic = {} as Record<MethodColorToken, string>;
  for (const key of Object.keys(methodColorsLight) as MethodColorToken[]) {
    Object.defineProperty(dynamic, key, {
      enumerable: true,
      get: () => activeMethod[key],
    });
  }
  return dynamic;
})();
