/**
 * Sign-out crash trap (2026-07-27).
 *
 * Context: tapping Sign Out on iOS (TestFlight build 66, iPad/iOS 26) aborts
 * the process — a fatal JS error fires during the sign-out sequence, RN's
 * release-mode policy turns it into RCTFatal, expo-updates' ErrorRecovery
 * re-raises, abort. The error's identity is unknown because BOTH normal
 * telemetry channels are dead on these builds: iOS Sentry has delivered zero
 * events since build 57, and locally-archived builds carry no EAS Update
 * channel. This module closes the loop through the one channel that
 * provably works — our own API.
 *
 * While ARMED (only during `signOut()`), the RN global error handler is
 * replaced with one that:
 *   1. reports the error (name/message/stack + the current step breadcrumb)
 *      to POST /api/mobile/diagnostic — fire-and-forget, needs the bearer,
 *      which is why arming happens BEFORE the session is revoked;
 *   2. mirrors it to Sentry (works on Android; harmless where broken);
 *   3. SWALLOWS the fatal instead of forwarding to the previous handler —
 *      sign-out ends in a full state reset + redirect to the welcome screen,
 *      so suppressing a fatal inside this brief window can't strand broken
 *      UI, whereas forwarding it kills the app (the bug being trapped).
 *
 * Disarming restores the previous handler exactly. Never armed outside the
 * sign-out window — this must not become a global crash-swallower.
 */
import * as Sentry from "@sentry/react-native";

type GlobalErrorHandler = (error: unknown, isFatal?: boolean) => void;

interface ErrorUtilsShape {
  getGlobalHandler: () => GlobalErrorHandler;
  setGlobalHandler: (handler: GlobalErrorHandler) => void;
}

/** RN installs ErrorUtils on the global; absent in plain-node tests. */
function errorUtils(): ErrorUtilsShape | null {
  const eu = (globalThis as { ErrorUtils?: ErrorUtilsShape }).ErrorUtils;
  return eu && typeof eu.setGlobalHandler === "function" ? eu : null;
}

let previousHandler: GlobalErrorHandler | null = null;
let armed = false;
let step = "start";

/** Record how far signOut got — included in the report so the trap names the
 *  failing leg even when the stack is minified. */
export function signOutTrapStep(name: string): void {
  step = name;
}

/** Fire-and-forget report through our own API. Dynamic import mirrors
 *  stores/auth.ts — keeps native-module-free test imports working. */
async function report(error: unknown): Promise<void> {
  const err = error instanceof Error ? error : new Error(String(error));
  try {
    Sentry.captureException(err, { tags: { signout_trap: step } });
  } catch {
    // Never let telemetry break the trap.
  }
  try {
    const { api } = await import("./api");
    const Constants = (await import("expo-constants")).default;
    const { Platform } = await import("react-native");
    await api.mobile.diagnostic({
      kind: "signout_fatal",
      message: `${err.name}: ${err.message}`.slice(0, 2000),
      stack: err.stack?.slice(0, 8000),
      step,
      build:
        Platform.OS === "ios"
          ? (Constants.expoConfig?.ios?.buildNumber ?? undefined)
          : String(Constants.expoConfig?.android?.versionCode ?? ""),
      platform: Platform.OS === "ios" ? "ios" : "android",
    });
  } catch {
    // Offline / already-revoked bearer — the report is best-effort.
  }
}

/** Install the trap. Idempotent; pairs with disarmSignOutTrap() in the
 *  caller's finally. */
export function armSignOutTrap(): void {
  const eu = errorUtils();
  if (!eu || armed) return;
  armed = true;
  step = "start";
  previousHandler = eu.getGlobalHandler();
  eu.setGlobalHandler((error, _isFatal) => {
    // Report, swallow. See the module doc for why swallowing is safe here.
    void report(error);
  });
}

/** Restore the pre-arm handler. Safe to call when not armed. */
export function disarmSignOutTrap(): void {
  const eu = errorUtils();
  if (!eu || !armed) return;
  armed = false;
  if (previousHandler) eu.setGlobalHandler(previousHandler);
  previousHandler = null;
}
