/**
 * Type scale. The web app's only font token is Inter (`--font-sans` in
 * app/globals.css); sizes follow the Tailwind default scale the web app
 * uses via utility classes.
 */

export const fontFamily = {
  sans: "Inter",
} as const;

export const fontSize = {
  xs: 12,
  sm: 14,
  base: 16,
  lg: 18,
  xl: 20,
  "2xl": 24,
  "3xl": 30,
  display: 36,
} as const;

export const fontWeight = {
  regular: "400",
  medium: "500",
  semibold: "600",
  bold: "700",
} as const;

export type FontSizeToken = keyof typeof fontSize;
