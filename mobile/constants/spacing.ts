/**
 * Spacing scale — Tailwind's default 4pt scale (the web app uses stock
 * Tailwind spacing; no custom values to mirror).
 */

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  "2xl": 32,
  "3xl": 48,
} as const;

/** Apple HIG minimum touch target — every interactive element ≥ 44pt. */
export const MIN_TOUCH_TARGET = 44;

export const borderRadius = {
  sm: 6,
  md: 10,
  lg: 16,
  full: 9999,
} as const;
