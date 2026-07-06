/**
 * Adaptive orientation policy — phones lock to portrait at runtime, large
 * screens (≥600dp smallest PHYSICAL dimension) rotate freely, iOS never
 * touches the ScreenOrientation API (static app.json portrait lock). The
 * manifest lock itself is removed by plugins/withAndroidAdaptiveOrientation
 * (tested separately) because Android 16 ignores it on large screens.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  platform: { OS: "android" },
  screen: { width: 411, height: 891 },
  lockAsync: vi.fn(async () => {}),
  unlockAsync: vi.fn(async () => {}),
}));

vi.mock("react-native", () => ({
  Platform: mocks.platform,
  Dimensions: { get: (kind: string) => (kind === "screen" ? mocks.screen : { width: 0, height: 0 }) },
}));
vi.mock("expo-screen-orientation", () => ({
  lockAsync: mocks.lockAsync,
  unlockAsync: mocks.unlockAsync,
  OrientationLock: { PORTRAIT_UP: "portrait-up" },
}));

import { applyOrientationPolicy, orientationPolicyFor } from "../../lib/orientation";

beforeEach(() => {
  mocks.platform.OS = "android";
  mocks.screen.width = 411;
  mocks.screen.height = 891;
  mocks.lockAsync.mockClear();
  mocks.unlockAsync.mockClear();
});

describe("orientationPolicyFor", () => {
  it("locks phones to portrait (smallest dimension under 600dp)", () => {
    expect(orientationPolicyFor(411, 891)).toBe("lock-portrait"); // Pixel 9
    expect(orientationPolicyFor(891, 411)).toBe("lock-portrait"); // same phone, landscape dims
    expect(orientationPolicyFor(384, 854)).toBe("lock-portrait");
  });

  it("unlocks tablets and unfolded foldables (≥600dp)", () => {
    expect(orientationPolicyFor(800, 1280)).toBe("unlock"); // tablet portrait
    expect(orientationPolicyFor(1280, 800)).toBe("unlock"); // tablet landscape
    expect(orientationPolicyFor(674, 841)).toBe("unlock"); // Fold inner display
  });

  it("uses the SMALLEST dimension, so a folded foldable's tall cover screen still locks", () => {
    expect(orientationPolicyFor(374, 941)).toBe("lock-portrait");
  });

  it("treats exactly 600dp as wide (Android's large-screen threshold is inclusive)", () => {
    expect(orientationPolicyFor(600, 960)).toBe("unlock");
  });
});

describe("applyOrientationPolicy", () => {
  it("locks portrait on a phone-sized screen", async () => {
    await applyOrientationPolicy();
    expect(mocks.lockAsync).toHaveBeenCalledWith("portrait-up");
    expect(mocks.unlockAsync).not.toHaveBeenCalled();
  });

  it("unlocks on a tablet-sized screen", async () => {
    mocks.screen.width = 1280;
    mocks.screen.height = 800;
    await applyOrientationPolicy();
    expect(mocks.unlockAsync).toHaveBeenCalled();
    expect(mocks.lockAsync).not.toHaveBeenCalled();
  });

  it("is a no-op on iOS (static app.json portrait lock)", async () => {
    mocks.platform.OS = "ios";
    await applyOrientationPolicy();
    expect(mocks.lockAsync).not.toHaveBeenCalled();
    expect(mocks.unlockAsync).not.toHaveBeenCalled();
  });

  it("swallows OS refusals (e.g. multi-window) instead of throwing", async () => {
    mocks.lockAsync.mockRejectedValueOnce(new Error("not resumed"));
    await expect(applyOrientationPolicy()).resolves.toBeUndefined();
  });
});
