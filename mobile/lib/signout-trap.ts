/**
 * Sign-out crash trap (2026-07-27; v2 same day).
 *
 * Context: tapping Sign Out on iOS (TestFlight build 66, iPad/iOS 26) aborted
 * the process — a fatal JS error fires during the sign-out sequence, RN's
 * release-mode policy turns it into RCTFatal, expo-updates' ErrorRecovery
 * re-raises, abort. Both normal telemetry channels are dead on locally-
 * archived iOS builds (Sentry: no iOS events since build 57; EAS Update: no
 * channel header until build 67), so this module reports through the one
 * channel that provably works — our own API.
 *
 * v2 lessons (build 67 froze instead of crashing, and no report arrived):
 *   • The reporter must NOT ride the api client: `request()` calls
 *     `getAccessToken()` → supabase — if the fatal originates inside
 *     supabase/auth internals, the reporter dies of the same disease. The
 *     bearer is captured at ARM time (supabase still healthy) and reports go
 *     out over a bare fetch.
 *   • A swallowed fatal can leave the interrupted promise chain unsettled —
 *     an await that never resolves = frozen UI. The trap therefore also
 *     emits begin/step/hang/complete beacons so a hang is visible
 *     server-side, and stores/auth.ts time-boxes EVERY awaited leg.
 *
 * While ARMED (only during `signOut()`), the RN global error handler is
 * replaced with one that reports the error + step breadcrumb and SWALLOWS
 * the fatal — sign-out ends in a full state reset + redirect, so suppressing
 * a fatal inside this brief window can't strand broken UI, whereas
 * forwarding it kills the app (the bug being trapped). Disarming restores
 * the previous handler exactly. Never armed outside the sign-out window.
 *
 * Server side: POST /api/mobile/diagnostic (authed, 10/min) → structured log
 * (`wrangler tail`, fingerprint `mobile-diagnostic:<kind>`). The begin/
 * complete beacons are TEMPORARY diagnostic verbosity — strip them once the
 * sign-out bug is dead.
 */
// Static import ONLY — `await import("react-native")` triggers Metro's
// importAll over RN core's lazy getters, which fatally throws on the unlinked
// deprecated PushNotificationIOS module (the very crash this trap exists to
// catch — see stores/auth.ts).
import { Platform } from "react-native";
import * as Sentry from "@sentry/react-native";

type GlobalErrorHandler = (error: unknown, isFatal?: boolean) => void;

interface ErrorUtilsShape {
  getGlobalHandler: () => GlobalErrorHandler;
  setGlobalHandler: (handler: GlobalErrorHandler) => void;
}

/** RN installs ErrorUtils on the global; absent in plain-node tests. Doubles
 *  as the "are we in RN?" gate — beacons are inert without it, so unit tests
 *  never fire real network calls. */
function errorUtils(): ErrorUtilsShape | null {
  const eu = (globalThis as { ErrorUtils?: ErrorUtilsShape }).ErrorUtils;
  return eu && typeof eu.setGlobalHandler === "function" ? eu : null;
}

/** Same expression as lib/api.ts BASE_URL — duplicated ON PURPOSE so the
 *  trap has zero imports from the api/supabase module graph at report time. */
const BASE_URL = process.env.EXPO_PUBLIC_API_URL ?? "https://makeitcompound.com";

let previousHandler: GlobalErrorHandler | null = null;
let armed = false;
let step = "start";
/** Bearer captured at arm time — see the v2 module doc. */
let trapToken: string | null = null;
let buildTag = "";
let platformTag: "ios" | "android" | undefined;

/** Record how far signOut got — included in every report so the trap names
 *  the failing leg even when the stack is minified. */
export function signOutTrapStep(name: string): void {
  step = name;
  void beacon("signout_step", name);
}

/** Raw-fetch report — no api client, no supabase, everything swallowed. */
async function beacon(kind: string, message: string, stack?: string): Promise<void> {
  if (!errorUtils()) return; // not RN (tests) — stay inert
  try {
    await fetch(`${BASE_URL}/api/mobile/diagnostic`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Compound-Client": "mobile",
        ...(trapToken ? { Authorization: `Bearer ${trapToken}` } : {}),
      },
      body: JSON.stringify({
        kind,
        message: message.slice(0, 2000),
        stack: stack?.slice(0, 8000),
        step,
        build: buildTag || undefined,
        platform: platformTag,
      }),
    });
  } catch {
    // Offline / revoked bearer — best-effort by design.
  }
}

/** Fatal-error report: server beacon + Sentry mirror (works on Android). */
function reportFatal(error: unknown): void {
  const err = error instanceof Error ? error : new Error(String(error));
  try {
    Sentry.captureException(err, { tags: { signout_trap: step } });
  } catch {
    // Never let telemetry break the trap.
  }
  void beacon("signout_fatal", `${err.name}: ${err.message}`, err.stack);
}

/** Emitted by stores/auth.ts when a time-boxed sign-out leg never settled —
 *  the "froze, no crash" signature. */
export function reportSignOutHang(leg: string): void {
  void beacon("signout_hang", leg);
}

/**
 * Install the trap and capture the report bearer while auth is still
 * healthy. Idempotent; pairs with disarmSignOutTrap() in the caller's
 * finally. Fire-and-forget async so callers stay synchronous.
 */
export function armSignOutTrap(): void {
  const eu = errorUtils();
  if (!eu || armed) return;
  armed = true;
  step = "start";
  previousHandler = eu.getGlobalHandler();
  eu.setGlobalHandler((error, _isFatal) => {
    // Report, swallow. See the module doc for why swallowing is safe here.
    reportFatal(error);
  });
  // Token + build/platform context, each isolated: a failure leaves the trap
  // armed with a token-less beacon (still visible in the tail as a 401).
  void (async () => {
    try {
      const { getAccessToken } = await import("./supabase");
      trapToken = await getAccessToken();
    } catch {
      trapToken = null;
    }
    try {
      const Constants = (await import("expo-constants")).default;
      platformTag = Platform.OS === "ios" ? "ios" : "android";
      buildTag =
        Platform.OS === "ios"
          ? (Constants.expoConfig?.ios?.buildNumber ?? "")
          : String(Constants.expoConfig?.android?.versionCode ?? "");
    } catch {
      // context is nice-to-have
    }
    void beacon("signout_begin", "armed");
  })();
}

/** Restore the pre-arm handler. Safe to call when not armed. */
export function disarmSignOutTrap(): void {
  const eu = errorUtils();
  if (!eu || !armed) return;
  armed = false;
  if (previousHandler) eu.setGlobalHandler(previousHandler);
  previousHandler = null;
}
