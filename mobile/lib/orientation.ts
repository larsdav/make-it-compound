import { Dimensions, Platform } from "react-native";
import * as ScreenOrientation from "expo-screen-orientation";
import { WIDE_SCREEN_MIN_DP } from "../constants/layout";

/**
 * Adaptive orientation policy (Android only).
 *
 * The manifest no longer locks MainActivity to portrait (the
 * withAndroidAdaptiveOrientation config plugin rewrites it to "unspecified" —
 * Android 16 ignores the lock on large screens anyway, and the Play Console
 * flags it). Instead the lock is applied at runtime: phones stay portrait,
 * large screens (≥600dp smallest dimension: tablets, unfolded foldables) are
 * free to rotate. iOS keeps the static portrait lock from app.json's
 * top-level `orientation` and never reaches the lock call here.
 */

export type OrientationPolicy = "lock-portrait" | "unlock";

/**
 * Pure policy: smallest PHYSICAL screen dimension under 600dp → portrait
 * lock. Deliberately screen-based, not window-based — in tablet split-screen
 * the window can be phone-sized, but locking there would be wrong (and
 * Android ignores orientation requests in multi-window anyway).
 */
export function orientationPolicyFor(
  screenWidth: number,
  screenHeight: number,
): OrientationPolicy {
  return Math.min(screenWidth, screenHeight) < WIDE_SCREEN_MIN_DP
    ? "lock-portrait"
    : "unlock";
}

/** Apply the policy for the current physical screen. Best-effort — the OS
 *  rejects orientation requests in some states (e.g. multi-window). */
export async function applyOrientationPolicy(): Promise<void> {
  if (Platform.OS !== "android") return;
  const { width, height } = Dimensions.get("screen");
  try {
    if (orientationPolicyFor(width, height) === "lock-portrait") {
      await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP);
    } else {
      await ScreenOrientation.unlockAsync();
    }
  } catch {
    // Ignore: transient OS refusals must never crash the app over rotation.
  }
}
