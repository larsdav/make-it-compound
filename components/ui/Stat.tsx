import type { ReactNode } from "react";

type Tone = "default" | "success" | "warning" | "danger" | "brand";
type Size = "md" | "lg";

const TONE: Record<Tone, string> = {
  default: "text-brand-black dark:text-ink-50",
  brand: "text-brand-green dark:text-mint",
  success: "text-success dark:text-mint",
  warning: "text-warning dark:text-gold-light",
  danger: "text-danger dark:text-danger-on-ink",
};

/**
 * Colors for a Stat sitting on an ALWAYS-DARK brand surface (the deep-evergreen
 * gradients used for heroes/featured cards, which look identical in light and
 * dark mode). The default TONE map assumes a LIGHT card and only swaps to a
 * light-on-dark color under `dark:` — so on one of those surfaces in LIGHT mode
 * it renders dark-on-dark, e.g. `brand` = Evergreen #0E5A41 on emerald-900
 * (the 2026-07-24 "FI Number is impossible to read" report on /app/plan).
 * These values carry no `dark:` variant precisely because the surface doesn't
 * change with the theme.
 */
const TONE_ON_DARK: Record<Tone, string> = {
  default: "text-white",
  brand:   "text-mint",
  success: "text-mint",
  warning: "text-gold-light",
  danger:  "text-danger-on-ink",
};

const SIZE: Record<Size, string> = {
  md: "text-2xl",
  lg: "text-3xl lg:text-4xl",
};

interface StatProps {
  /** Caption above the value (e.g. "Safe to spend"). */
  label: ReactNode;
  /** The metric — pre-formatted (currency string, count, %). */
  value: ReactNode;
  /** Supporting line under the value. */
  hint?: ReactNode;
  /** Color the value to signal status (default = ink). */
  tone?: Tone;
  size?: Size;
  /**
   * Set on an ALWAYS-DARK brand surface (deep-evergreen hero/featured-card
   * gradients) — those render the same in both themes, so the normal
   * light-mode colors would be dark-on-dark. Not needed for `dark:` UI
   * surfaces (ink cards), which the standard tones already handle.
   */
  onDark?: boolean;
  className?: string;
}

/**
 * Metric display — a labeled statistic (label + big value + optional hint).
 * The standard for dashboard / report numbers, so currency and metric figures
 * read consistently (they're DATA, not headings). Value is pre-formatted
 * (integer-cents money via `CurrencyDisplay`/`fmtCents`).
 *
 * @category Display
 */
export default function Stat({ label, value, hint, tone = "default", size = "md", onDark = false, className = "" }: StatProps) {
  const labelClass = onDark ? "text-white/70" : "text-sage";
  const hintClass  = onDark ? "text-white/60" : "text-sage";
  const valueClass = onDark ? TONE_ON_DARK[tone] : TONE[tone];
  return (
    <div className={className}>
      <p className={`text-xs font-semibold uppercase tracking-wider ${labelClass}`}>{label}</p>
      <p className={`font-bold tabular-nums leading-tight mt-1 ${SIZE[size]} ${valueClass}`}>{value}</p>
      {hint && <p className={`mt-1 text-xs leading-relaxed ${hintClass}`}>{hint}</p>}
    </div>
  );
}
