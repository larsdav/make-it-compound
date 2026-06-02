/**
 * Brand palette — mirrors app/globals.css on the web.
 *
 * Source of truth: web Tailwind theme. If those values change, update
 * here too. Keep this small — every additional color is a maintenance
 * tax for cross-platform parity.
 */

export const colors = {
  brand: {
    green:      "#085041",
    greenLight: "#F0F7F4",
    gold:       "#EF9F27",
    cream:      "#FAF8F4",
    black:      "#1A1A18",
  },
  text: {
    primary:   "#1A1A18",
    secondary: "#5C5C5C",
    muted:     "#8A8A8A",
    inverse:   "#FFFFFF",
  },
  surface: {
    background: "#FAF8F4",
    card:       "#FFFFFF",
    border:     "#E5E5E0",
    divider:    "#EFEDE7",
  },
  state: {
    success: "#10B981",
    warn:    "#EF9F27",
    error:   "#DC2626",
    info:    "#085041",
  },
} as const;

export type ColorToken = typeof colors;
