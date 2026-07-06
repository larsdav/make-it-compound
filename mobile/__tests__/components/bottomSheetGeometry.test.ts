/**
 * BottomSheet geometry — the math behind the sheet's snap positions and the
 * visible-content sizing that keeps a list's tail on screen at the lower snap
 * (the 2026-06-18 "categories dropdown cut off" / "envelope picker missing
 * options" fix). Pure functions so they can run in the node test env without
 * reanimated.
 */

import { describe, expect, it } from "vitest";
import {
  bottomSheetSnaps,
  nearestSnapTarget,
  visibleSheetHeight,
} from "../../components/ui/bottomSheetGeometry";

const SCREEN = 800;

describe("bottomSheetSnaps", () => {
  it("derives body/snap heights from the screen height and fractions", () => {
    const s = bottomSheetSnaps(SCREEN, [0.6, 0.9]);
    expect(s.halfHeight).toBe(480); // 0.6 * 800
    expect(s.fullHeight).toBe(720); // 0.9 * 800
    expect(s.halfY).toBe(240); // fullHeight - halfHeight: offscreen at rest
    expect(s.closedY).toBe(720); // whole body offscreen when dismissed
  });

  it("orders snap targets ascending: fully open, half, closed", () => {
    const s = bottomSheetSnaps(SCREEN, [0.5, 0.9]);
    expect(s.snapTargets).toEqual([0, s.halfY, s.closedY]);
    expect(s.snapTargets[0]).toBeLessThan(s.snapTargets[1]);
    expect(s.snapTargets[1]).toBeLessThan(s.snapTargets[2]);
  });

  it("handles a single-snap-fraction sheet (equal points) without a negative offset", () => {
    const s = bottomSheetSnaps(SCREEN, [0.5, 0.5]);
    expect(s.halfY).toBe(0);
    expect(s.fullHeight).toBe(s.halfHeight);
  });

  it("defaults hiddenExtra to 0 (phone edge-to-edge sheet: closed = body height)", () => {
    const s = bottomSheetSnaps(SCREEN, [0.5, 0.9]);
    expect(s.closedY).toBe(s.fullHeight);
  });

  it("adds hiddenExtra to the closed stop so a floating sheet fully hides", () => {
    // The wide-screen floating sheet sits `gap` above the bottom edge; without
    // the extra travel its top `gap` px would peek above the screen bottom at
    // the closed position.
    const GAP = 12 + 24; // 12 aesthetic + typical bottom inset
    const s = bottomSheetSnaps(SCREEN, [0.5, 0.9], GAP);
    expect(s.closedY).toBe(s.fullHeight + GAP);
    // Open/half stops are unaffected — only the dismissal travel grows.
    const flat = bottomSheetSnaps(SCREEN, [0.5, 0.9]);
    expect(s.halfY).toBe(flat.halfY);
    expect(s.fullHeight).toBe(flat.fullHeight);
    expect(s.snapTargets).toEqual([0, s.halfY, s.closedY]);
  });

  it("keeps the dismissal signal consistent: nearestSnapTarget lands on the extended closedY", () => {
    const s = bottomSheetSnaps(SCREEN, [0.5, 0.9], 36);
    expect(nearestSnapTarget(s.closedY + 100, s.snapTargets)).toBe(s.closedY);
  });
});

describe("visibleSheetHeight", () => {
  it("equals the shorter snap height at the resting position (no cutoff)", () => {
    // The core invariant of the fix: at rest the content region is exactly the
    // VISIBLE window, so flex-1 children don't extend below the fold.
    const s = bottomSheetSnaps(SCREEN, [0.6, 0.9]);
    expect(visibleSheetHeight(s.halfY, s.fullHeight)).toBe(s.halfHeight);
  });

  it("equals the full body height when fully open (translateY 0)", () => {
    const s = bottomSheetSnaps(SCREEN, [0.6, 0.9]);
    expect(visibleSheetHeight(0, s.fullHeight)).toBe(s.fullHeight);
  });

  it("collapses to zero when fully dismissed", () => {
    const s = bottomSheetSnaps(SCREEN, [0.6, 0.9]);
    expect(visibleSheetHeight(s.closedY, s.fullHeight)).toBe(0);
  });

  it("grows monotonically as the sheet is dragged up (translateY decreases)", () => {
    const s = bottomSheetSnaps(SCREEN, [0.5, 0.9]);
    expect(visibleSheetHeight(s.halfY, s.fullHeight)).toBeLessThan(
      visibleSheetHeight(0, s.fullHeight),
    );
  });
});

describe("nearestSnapTarget", () => {
  const s = bottomSheetSnaps(SCREEN, [0.5, 0.9]); // targets: [0, 320, 720]

  it("snaps to fully-open near the top", () => {
    expect(nearestSnapTarget(40, s.snapTargets)).toBe(0);
  });

  it("snaps to the half stop in the middle", () => {
    expect(nearestSnapTarget(300, s.snapTargets)).toBe(s.halfY);
  });

  it("snaps to closed when projected (e.g. flung) past the half stop", () => {
    expect(nearestSnapTarget(600, s.snapTargets)).toBe(s.closedY);
  });

  it("uses the projected position, so an upward fling from rest re-opens", () => {
    // resting at halfY (320) but velocity projects toward 0 → fully open
    expect(nearestSnapTarget(120, s.snapTargets)).toBe(0);
  });

  it("treats the closed target as the dismissal signal", () => {
    expect(nearestSnapTarget(900, s.snapTargets)).toBe(s.closedY);
  });
});
