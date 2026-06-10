/**
 * Brand palette — exact mirror of the web app's `@theme` block in
 * app/globals.css. The semantic aliases map onto the same five brand values
 * (no invented colors) and match mobile/tailwind.config.js — update all
 * three places together if the palette ever changes.
 */

export const brand = {
  green: "#085041",
  gold: "#EF9F27",
  cream: "#FAF8F4",
  black: "#1A1A18",
  greenLight: "#F0F7F4",
} as const;

export const colors = {
  ...brand,
  background: brand.cream,
  foreground: brand.black,
  primary: brand.green,
  accent: brand.gold,
  surface: "#FFFFFF",
  muted: brand.greenLight,
  mutedForeground: "#6B7069",
  border: "#E5E2DA",
  danger: "#B3261E",
  warning: "#B45309",
  success: brand.green,
} as const;

export type ColorToken = keyof typeof colors;
