import type { CSSProperties } from "react";

type Height = "sm" | "md" | "lg";
type Orientation = "horizontal" | "vertical";

const HEIGHT: Record<Height, string> = { sm: "h-1.5", md: "h-2", lg: "h-4" };

/** One slice of a multi-series bar (e.g. a web/mobile split). Each segment's
 *  size is a percentage of the shared `max` (NOT of the segment total), so
 *  segments naturally stack without overflowing when their sum ≤ `max`. */
interface ProgressBarSegment {
  value: number;
  /** Tailwind fill color class for this segment. Ignored if `style` is set. */
  className?: string;
  /** Inline fill style — takes precedence over `className` for this segment. */
  style?: CSSProperties;
  /** Rendered as a native `title` tooltip on the segment. */
  label?: string;
}

interface ProgressBarProps {
  /** Current value (0…`max`). Ignored when `segments` is provided. */
  value?: number;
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
  /** "horizontal" (default) fills left→right; "vertical" fills bottom→top —
   *  set a fixed-height `className` (e.g. `h-32`) so the fill has room to grow. */
  orientation?: Orientation;
  /** Renders a stacked multi-series bar instead of a single fill — each
   *  segment sized as `value / max` (see `ProgressBarSegment`). Takes
   *  precedence over `value`/`fillClassName`/`fillStyle` when provided. */
  segments?: ProgressBarSegment[];
}

/**
 * Track + fill progress bar — the standard for budget / goal / pace progress
 * (replaces hand-rolled `rounded-full h-2` track divs). Brand-green fill on the
 * neutral track by default; pass `fillStyle` for category/data colors.
 *
 * Also supports a stacked multi-series bar (`segments`) and a vertical
 * orientation (`orientation="vertical"`) for small bar-chart columns — both
 * additive; the single-value horizontal bar is unchanged for existing callers.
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
  orientation = "horizontal",
  segments,
}: ProgressBarProps) {
  const effectiveMax = max > 0 ? max : 1;
  const total = segments ? segments.reduce((s, seg) => s + seg.value, 0) : (value ?? 0);
  const ariaNow = Math.round(Math.min(100, Math.max(0, (total / effectiveMax) * 100)));
  const segPct = (v: number) => (max > 0 ? Math.min(100, Math.max(0, (v / effectiveMax) * 100)) : 0);

  if (orientation === "vertical") {
    return (
      <div
        role="progressbar"
        aria-valuenow={ariaNow}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={ariaLabel}
        className={`w-full rounded-t-[3px] bg-stone-100 dark:bg-ink-750 overflow-hidden flex flex-col-reverse ${className}`}
      >
        {segments
          ? segments.map((seg, i) => (
              <div
                key={i}
                className={`w-full transition-all ${seg.style ? "" : (seg.className ?? fillClassName)}`}
                style={{ height: `${segPct(seg.value)}%`, ...seg.style }}
                title={seg.label}
              />
            ))
          : (
            <div
              className={`w-full transition-all ${fillStyle ? "" : fillClassName}`}
              style={{ height: `${segPct(value ?? 0)}%`, ...fillStyle }}
            />
          )}
      </div>
    );
  }

  if (segments) {
    return (
      <div
        role="progressbar"
        aria-valuenow={ariaNow}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={ariaLabel}
        className={`w-full ${HEIGHT[height]} rounded-full bg-stone-100 dark:bg-ink-750 overflow-hidden flex ${className}`}
      >
        {segments.map((seg, i) => (
          <div
            key={i}
            className={`h-full transition-all ${seg.style ? "" : (seg.className ?? fillClassName)}`}
            style={{ width: `${segPct(seg.value)}%`, ...seg.style }}
            title={seg.label}
          />
        ))}
      </div>
    );
  }

  const pct = segPct(value ?? 0);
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
