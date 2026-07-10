/**
 * Push-permission "priming" — a soft, in-app ask shown BEFORE the real OS
 * permission dialog, so the user has context ("here's what you get") instead
 * of a cold system prompt on the very first authenticated launch. iOS in
 * particular treats a decline as close to permanent (re-asking requires the
 * user to dig into system Settings), so burning that one shot on a
 * context-free cold prompt is a one-way door — this module's job is to only
 * show our own modal when it stands a real chance of landing well.
 *
 * `shouldShowPushPriming()` gates on:
 *   (a) the OS permission is still `undetermined` — never re-shown once the
 *       user has answered the real dialog, whichever way;
 *   (b) we haven't already driven the user to the real prompt twice
 *       ({@link MAX_PRIMING_ASKS}) — a defensive cap for platforms that can
 *       reset a permission back to undetermined out of band (e.g. Android's
 *       permission auto-reset for unused apps), so a stale install can't
 *       re-prime forever;
 *   (c) no decline in the last {@link DECLINE_COOLDOWN_MS};
 *   (d) at least {@link MIN_SESSIONS_BEFORE_PRIMING} recorded app sessions —
 *       reuses lib/store-review.ts's session counter (`getSessionCount`)
 *       rather than keeping a second one, so never prime on a cold first
 *       launch.
 *
 * State persists in SecureStore as one small JSON blob (mirrors
 * lib/store-review.ts's pattern). Corrupt/legacy blobs read as fresh
 * (askCount 0, no decline) — fine, since `shouldShowPushPriming` fails
 * CLOSED (never shows) on any error anyway, including a storage read hiccup.
 */

import * as SecureStore from "expo-secure-store";
import * as Notifications from "expo-notifications";
import { getSessionCount } from "./store-review";

const KEY = "mic-push-priming";

/** Never drive the user to the real OS prompt more than this many times via
 *  the priming modal. */
export const MAX_PRIMING_ASKS = 2;
/** After a "Not now", wait at least this long before priming again. */
export const DECLINE_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000;
/** Minimum recorded app sessions (lib/store-review's counter) before the
 *  first ask — never prime on a cold first launch. */
export const MIN_SESSIONS_BEFORE_PRIMING = 2;

interface PrimingState {
  /** ISO timestamp of the last "Not now", or null if never declined. */
  declinedAt: string | null;
  /** Times the user has been driven to the real OS prompt via this modal. */
  askCount: number;
}

const FRESH_STATE: PrimingState = { declinedAt: null, askCount: 0 };

/** Pure: parse a stored blob, tolerating corruption and legacy shapes. */
function parsePrimingState(raw: string | null): PrimingState {
  if (!raw) return { ...FRESH_STATE };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ...FRESH_STATE };
    }
    const o = parsed as Record<string, unknown>;
    return {
      declinedAt: typeof o.declinedAt === "string" ? o.declinedAt : null,
      askCount:
        typeof o.askCount === "number" && Number.isFinite(o.askCount) && o.askCount >= 0
          ? Math.floor(o.askCount)
          : 0,
    };
  } catch {
    return { ...FRESH_STATE };
  }
}

async function readState(): Promise<PrimingState> {
  const raw = await SecureStore.getItemAsync(KEY);
  return parsePrimingState(raw);
}

/**
 * True only when every gate passes (see the module doc for (a)–(d)). Fails
 * CLOSED (returns false) on any error — a permission check or storage hiccup
 * must never surface an unexpected modal.
 */
export async function shouldShowPushPriming(): Promise<boolean> {
  try {
    // (a) Only while the OS permission is still undetermined.
    const settings = await Notifications.getPermissionsAsync();
    if (settings.status !== "undetermined") return false;

    const state = await readState();

    // (b) At most MAX_PRIMING_ASKS real prompts driven via this modal.
    if (state.askCount >= MAX_PRIMING_ASKS) return false;

    // (c) 14-day cooldown after a decline.
    if (state.declinedAt !== null) {
      const declinedAt = Date.parse(state.declinedAt);
      if (Number.isFinite(declinedAt) && Date.now() - declinedAt < DECLINE_COOLDOWN_MS) {
        return false;
      }
    }

    // (d) Never on a cold first launch.
    const sessions = await getSessionCount();
    if (sessions < MIN_SESSIONS_BEFORE_PRIMING) return false;

    return true;
  } catch {
    return false;
  }
}

/**
 * Record that the priming modal drove the user to the real OS prompt (bumps
 * `askCount`). Call BEFORE triggering `registerForPushNotifications()`.
 * Best-effort — never throws.
 */
export async function recordPrimingShown(): Promise<void> {
  try {
    const state = await readState();
    await SecureStore.setItemAsync(
      KEY,
      JSON.stringify({ ...state, askCount: state.askCount + 1 } satisfies PrimingState),
    );
  } catch {
    // Storage hiccup — worst case we prime again next session.
  }
}

/**
 * Record that the user tapped "Not now" (starts the 14-day cooldown).
 * Best-effort — never throws.
 */
export async function recordPrimingDeclined(): Promise<void> {
  try {
    const state = await readState();
    await SecureStore.setItemAsync(
      KEY,
      JSON.stringify({ ...state, declinedAt: new Date().toISOString() } satisfies PrimingState),
    );
  } catch {
    // Storage hiccup — worst case we prime again sooner than intended.
  }
}
