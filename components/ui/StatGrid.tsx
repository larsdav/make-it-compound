import type { ReactNode } from "react";

type Cols = 2 | 3 | 4;
type BaseCols = 1 | 2;

// Static class strings only — Tailwind's content scanner needs each full
// utility token to appear literally in source, so this can't be built via
// template-string interpolation (`grid-cols-${n}`).
const GRID: Record<Cols, Record<BaseCols, string>> = {
  2: {
    1: "grid-cols-1 sm:grid-cols-2",
    2: "grid-cols-2", // no distinct sm shape — already 2-wide throughout
  },
  3: {
    1: "grid-cols-1 sm:grid-cols-3",
    2: "grid-cols-2 sm:grid-cols-3",
  },
  4: {
    1: "grid-cols-1 sm:grid-cols-4",
    2: "grid-cols-2 sm:grid-cols-4",
  },
};

// Default base (pre-`sm`) column count per `cols` — the shape each of the
// app's stat-row call sites actually uses below the `sm` breakpoint.
const DEFAULT_BASE: Record<Cols, BaseCols> = {
  2: 1,
  3: 1,
  4: 2,
};

interface StatGridProps {
  children: ReactNode;
  /** Column count at the `sm` breakpoint and up (default 3 — the app's most
   *  common stat-row shape). */
  cols?: Cols;
  /** Override the base (below-`sm`) column count when a site's grid doesn't
   *  stack to the default (e.g. a 3-col grid that's already 2-wide on
   *  mobile instead of stacking to 1-wide). */
  baseCols?: BaseCols;
  className?: string;
}

/**
 * Standard stat-tile grid — the responsive row of small metric tiles used
 * across /app (interest, taxes, retirement, …). Fixes the gap at the
 * canonical `gap-4` (pages had drifted to `gap-2`/`gap-3`) and the
 * base→`sm` column shape so tile rows read consistently everywhere. Pass
 * pre-built tiles (e.g. `<Stat>` cards) as children.
 *
 * @category Display
 */
export default function StatGrid({ children, cols = 3, baseCols, className = "" }: StatGridProps) {
  const base = baseCols ?? DEFAULT_BASE[cols];
  return <div className={`grid ${GRID[cols][base]} gap-4 ${className}`}>{children}</div>;
}
