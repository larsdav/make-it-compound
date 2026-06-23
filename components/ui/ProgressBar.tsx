import type { CSSProperties } from "react";

type Height = "sm" | "md";

const HEIGHT: Record<Height, string> = { sm: "h-1.5", md: "h-2" };

interface ProgressBarProps {
  /** Current value (0…`max`). */
  value: number;
  /** Max value (default 100, i.e. `value` is a percent). */
  max?: number;
  /** Tailwind fill color class (default `bg-brand-green`). */
  fillClassName?: string;
  /** Inline fill style — for DATA/category colors that aren't brand tokens
   *  (e.g. `{ backgroundColor: category.color }`); takes precedence visually. */
  fillStyle?: CSSProperties;
  height?: Height;
  className?: string;
  "aria-label"?: string;
}

/**
 * Track + fill progress bar — the standard for budget / goal / pace progress
 * (replaces hand-rolled `rounded-full h-2` track divs). Brand-green fill on the
 * neutral track by default; pass `fillStyle` for category/data colors.
 *
 * @category Feedback
 */
export default function ProgressBar({
  value,
  max = 100,
  fillClassName = "bg-brand-green",
  fillStyle,
  height = "md",
  className = "",
  "aria-label": ariaLabel,
}: ProgressBarProps) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div
      role="progressbar"
      aria-valuenow={Math.round(pct)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={ariaLabel}
      className={`w-full ${HEIGHT[height]} rounded-full bg-stone-100 dark:bg-ink-750 overflow-hidden ${className}`}
    >
      <div
        className={`${HEIGHT[height]} rounded-full transition-all ${fillStyle ? "" : fillClassName}`}
        style={{ width: `${pct}%`, ...fillStyle }}
      />
    </div>
  );
}
