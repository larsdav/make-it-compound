/**
 * Brand palette — mirrors app/globals.css on the web.
 *
 * Source of truth: web Tailwind theme. If those values change, update
 * here too. Keep this small — every additional color is a maintenance
 * tax for cross-platform parity.
 */

export const colors = {
  brand: {
    green:       "#085041",
    greenDark:   "#063D31",
    greenLight:  "#F0F7F4",
    greenBorder: "#CBE0D7",
    gold:        "#EF9F27",
    goldLight:   "#FDF3E2",
    cream:       "#FAF8F4",
    black:       "#1A1A18",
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
    border:     "#ECE9E2",
    divider:    "#F2F0EA",
    subtle:     "#F7F5F0",
  },
  state: {
    success:      "#10B981",
    successLight: "#E7F6EF",
    warn:         "#EF9F27",
    warnLight:    "#FDF3E2",
    error:        "#DC2626",
    errorLight:   "#FBEAEA",
    info:         "#085041",
  },
} as const;

export type ColorToken = typeof colors;
