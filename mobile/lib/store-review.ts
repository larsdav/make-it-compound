/**
 * Native in-app store-review prompting (expo-store-review), fired only at
 * emotional-peak moments (goal completed, fresh weekly win, month closed
 * with money saved) — never on launch, login, errors, the paywall, or
 * settings.
 *
 * The OS ultimately decides whether the rating card appears (Apple caps it
 * at ~3/year regardless), so this module's job is to be a good citizen and
 * only ASK when every local gate passes:
 *
 *   • never in the first {@link MIN_SESSIONS_BEFORE_PROMPT} app sessions
 *     (cold starts, counted by `recordAppSession()` in app/_layout.tsx);
 *   • at most once per {@link PROMPT_COOLDOWN_MS} (120 days) AND once per
 *     native app version (`Application.nativeApplicationVersion`);
 *   • never within {@link ERROR_QUIET_MS} of an error surface having been
 *     shown (`noteErrorShown()` — wired into ErrorState + error toasts);
 *   • only when `StoreReview.isAvailableAsync()` says the platform can show
 *     the native card.
 *
 * Fire-and-forget: `maybeRequestReview()` returns void immediately and can
 * never throw or reject — a review prompt must never break a happy moment.
 *
 * State persists in SecureStore as one small JSON blob (the app's standard
 * store for device-local preference data — see lib/suggestion-dismissals.ts;
 * AsyncStorage is not installed). Corrupt/legacy blobs read as a fresh state
 * (sessions 0), which fails CLOSED for prompting — the safe direction.
 */

import * as SecureStore from "expo-secure-store";
import * as Application from "expo-application";
import * as StoreReview from "expo-store-review";
import { trackEvent } from "./analytics";

const KEY = "mic-store-review";

/** Prompting is blocked for this many initial app sessions (cold starts). */
export const MIN_SESSIONS_BEFORE_PROMPT = 5;
/** Minimum gap between two prompts: 120 days. */
export const PROMPT_COOLDOWN_MS = 120 * 24 * 60 * 60 * 1000;
/** No prompt within this window after an error surface was shown. */
export const ERROR_QUIET_MS = 10_000;

export interface ReviewState {
  /** Cold starts recorded so far (recordAppSession). */
  sessions: number;
  /** Epoch ms of the last prompt attempt, null if never prompted. */
  promptedAt: number | null;
  /** Native app version at the last prompt attempt. */
  promptedVersion: string | null;
}

const FRESH_STATE: ReviewState = { sessions: 0, promptedAt: null, promptedVersion: null };

/** Positive-moment triggers eligible to request a review — see the module
 *  doc for the "never on launch/login/errors/paywall/settings" rule. Keep
 *  this list in sync with every `maybeRequestReview` call site. */
export type ReviewTrigger =
  | "goal_completed"
  | "debt_paid_off"
  | "weekly_win_viewed"
  | "monthly_report_saved";

/** Session-scoped: when an error surface was last shown (never persisted). */
let lastErrorShownAt: number | null = null;
/** Prevents two triggers racing past the async gates in the same session. */
let attemptInFlight = false;

/**
 * Record that an error surface (full-screen ErrorState, error toast) was
 * shown, blocking review prompts for the next {@link ERROR_QUIET_MS}.
 * Synchronous and dependency-free — safe to call from any render/effect.
 */
export function noteErrorShown(): void {
  lastErrorShownAt = Date.now();
}

/** Pure: parse a stored blob, tolerating corruption and legacy shapes. */
export function parseReviewState(raw: string | null): ReviewState {
  if (!raw) return { ...FRESH_STATE };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ...FRESH_STATE };
    }
    const o = parsed as Record<string, unknown>;
    return {
      sessions:
        typeof o.sessions === "number" && Number.isFinite(o.sessions) && o.sessions >= 0
          ? Math.floor(o.sessions)
          : 0,
      promptedAt:
        typeof o.promptedAt === "number" && Number.isFinite(o.promptedAt) ? o.promptedAt : null,
      promptedVersion: typeof o.promptedVersion === "string" ? o.promptedVersion : null,
    };
  } catch {
    return { ...FRESH_STATE };
  }
}

/** Pure: every persisted gate in one place (the error gate is session-local). */
export function shouldPromptReview(state: ReviewState, now: number, version: string): boolean {
  if (state.sessions <= MIN_SESSIONS_BEFORE_PROMPT) return false; // first 5 sessions
  if (state.promptedVersion === version) return false; // once per app version
  if (state.promptedAt !== null && now - state.promptedAt < PROMPT_COOLDOWN_MS) return false; // 120d
  return true;
}

/**
 * Count one app session (cold start). Called once per launch from the root
 * layout's cold-start effect. Best-effort — never throws.
 */
export async function recordAppSession(): Promise<void> {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
    const state = parseReviewState(raw);
    await SecureStore.setItemAsync(KEY, JSON.stringify({ ...state, sessions: state.sessions + 1 }));
  } catch {
    // Storage hiccup → this session simply doesn't count toward the minimum.
  }
}

/**
 * Current recorded app-session count (the same counter `recordAppSession`
 * increments) — exposed so other engagement gates (e.g. lib/push-priming.ts's
 * session-minimum check) share this one counter instead of drifting with a
 * second one. Fails closed (returns 0, the conservative value for a gate
 * keyed on "at least N sessions") on any storage error.
 */
export async function getSessionCount(): Promise<number> {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
    return parseReviewState(raw).sessions;
  } catch {
    return 0;
  }
}

/**
 * The awaitable core of maybeRequestReview — exported for tests only.
 * Resolves without throwing in every case.
 */
export async function attemptReview(trigger: ReviewTrigger): Promise<void> {
  if (attemptInFlight) return;
  attemptInFlight = true;
  try {
    const now = Date.now();
    if (lastErrorShownAt !== null && now - lastErrorShownAt < ERROR_QUIET_MS) return;
    if (!(await StoreReview.isAvailableAsync())) return;

    const raw = await SecureStore.getItemAsync(KEY);
    const state = parseReviewState(raw);
    const version = Application.nativeApplicationVersion ?? "unknown";
    if (!shouldPromptReview(state, now, version)) return;

    // Mark BEFORE requesting: requestReview() resolving says nothing about
    // whether the OS actually showed the card, and over-marking (skip a
    // future prompt) is the safe failure vs double-prompting.
    await SecureStore.setItemAsync(
      KEY,
      JSON.stringify({ ...state, promptedAt: now, promptedVersion: version } satisfies ReviewState),
    );
    trackEvent("review_prompted", { trigger });
    await StoreReview.requestReview();
  } catch {
    // Never let review plumbing surface an error at a happy-path moment.
  } finally {
    attemptInFlight = false;
  }
}

/**
 * Ask the OS for the native rating card if (and only if) every local gate
 * passes. Fire-and-forget: returns immediately, never throws/rejects, never
 * blocks UI. Call from POSITIVE moments only.
 */
export function maybeRequestReview(trigger: ReviewTrigger): void {
  void attemptReview(trigger);
}
