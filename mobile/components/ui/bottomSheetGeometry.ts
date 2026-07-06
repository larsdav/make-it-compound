/**
 * Pure geometry for `BottomSheet` — kept out of the component so it can be
 * unit-tested (the component itself pulls in reanimated/gesture-handler and
 * can't run in the node test env).
 *
 * Model: the sheet body is `fullHeight` tall (the tallest snap) and slides via
 * `translateY` measured from the fully-open position. The bottom `translateY`
 * worth of the body sits offscreen, so the VISIBLE region is the top
 * `fullHeight − translateY`. Sizing the content to that visible height is what
 * keeps a list's tail on screen at the lower snap (the cutoff fix).
 */

export interface SheetSnaps {
  /** Body height = the tallest snap. */
  fullHeight: number;
  /** Height of the shorter (resting) snap. */
  halfHeight: number;
  /** translateY at the resting snap (offscreen portion of the body). */
  halfY: number;
  /** translateY when fully dismissed (whole body offscreen). */
  closedY: number;
  /** Snap stops for translateY, ascending: fully open, half, closed. */
  snapTargets: [number, number, number];
}

/**
 * Resolve the snap geometry for a screen height + ascending snap fractions.
 *
 * `hiddenExtra`: extra translateY needed to fully hide the body beyond its own
 * height — the floating wide-screen sheet sits `bottom: gap` above the screen
 * edge, so sliding by `fullHeight` alone would leave the top `gap` px peeking.
 */
export function bottomSheetSnaps(
  screenHeight: number,
  snapPoints: [number, number],
  hiddenExtra = 0,
): SheetSnaps {
  const halfHeight = snapPoints[0] * screenHeight;
  const fullHeight = snapPoints[1] * screenHeight;
  const halfY = fullHeight - halfHeight;
  const closedY = fullHeight + hiddenExtra;
  return { fullHeight, halfHeight, halfY, closedY, snapTargets: [0, halfY, closedY] };
}

/**
 * Visible content height at a given translateY. This is the height the sheet's
 * content region is sized to so flex children stay on screen.
 */
export function visibleSheetHeight(translateY: number, fullHeight: number): number {
  "worklet";
  return fullHeight - translateY;
}

/** The nearest snap stop to a (velocity-)projected translateY. */
export function nearestSnapTarget(projectedY: number, snapTargets: readonly number[]): number {
  "worklet";
  let target = snapTargets[0] ?? 0;
  for (const t of snapTargets) {
    if (Math.abs(projectedY - t) < Math.abs(projectedY - target)) target = t;
  }
  return target;
}
