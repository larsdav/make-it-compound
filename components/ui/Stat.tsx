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
export default function Stat({ label, value, hint, tone = "default", size = "md", className = "" }: StatProps) {
  return (
    <div className={className}>
      <p className="text-xs font-semibold uppercase tracking-wider text-sage">{label}</p>
      <p className={`font-bold tabular-nums leading-tight mt-1 ${SIZE[size]} ${TONE[tone]}`}>{value}</p>
      {hint && <p className="mt-1 text-xs text-sage leading-relaxed">{hint}</p>}
    </div>
  );
}
