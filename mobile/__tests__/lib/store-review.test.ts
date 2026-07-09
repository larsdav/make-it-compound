/**
 * lib/store-review — gating for the native in-app rating prompt. Contracts:
 * never in the first 5 sessions, at most once per 120 days AND once per
 * native app version, never while the platform says the card is unavailable,
 * never shortly after an error surface, and the whole path never throws.
 * Corrupt/legacy blobs read as a fresh state (sessions 0), which fails
 * CLOSED for prompting.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { store, appMeta, storeReviewMock, trackEventMock } = vi.hoisted(() => ({
  store: new Map<string, string>(),
  appMeta: { version: "1.2.3" as string | null },
  storeReviewMock: {
    isAvailableAsync: vi.fn<() => Promise<boolean>>(),
    requestReview: vi.fn<() => Promise<void>>(),
  },
  trackEventMock: vi.fn(),
}));

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async (k: string) => store.get(k) ?? null),
  setItemAsync: vi.fn(async (k: string, v: string) => void store.set(k, v)),
}));
vi.mock("expo-application", () => ({
  get nativeApplicationVersion() {
    return appMeta.version;
  },
}));
vi.mock("expo-store-review", () => storeReviewMock);
vi.mock("../../lib/analytics", () => ({ trackEvent: trackEventMock }));

const KEY = "mic-store-review";
const DAY = 24 * 60 * 60 * 1000;

type Mod = typeof import("../../lib/store-review");
let mod: Mod;

/** Seed a persisted state where every gate passes unless overridden. */
function seed(overrides: Partial<{ sessions: number; promptedAt: number | null; promptedVersion: string | null }> = {}) {
  store.set(
    KEY,
    JSON.stringify({ sessions: 10, promptedAt: null, promptedVersion: null, ...overrides }),
  );
}

function persisted() {
  return JSON.parse(store.get(KEY) ?? "null") as {
    sessions: number;
    promptedAt: number | null;
    promptedVersion: string | null;
  } | null;
}

beforeEach(async () => {
  store.clear();
  storeReviewMock.isAvailableAsync.mockReset().mockResolvedValue(true);
  storeReviewMock.requestReview.mockReset().mockResolvedValue(undefined);
  trackEventMock.mockReset();
  appMeta.version = "1.2.3";
  // Fresh module per test — lastErrorShownAt / attemptInFlight are
  // module-level session state.
  vi.resetModules();
  mod = await import("../../lib/store-review");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("parseReviewState", () => {
  it("round-trips a valid blob", () => {
    expect(mod.parseReviewState('{"sessions":7,"promptedAt":123,"promptedVersion":"1.0.0"}')).toEqual({
      sessions: 7,
      promptedAt: 123,
      promptedVersion: "1.0.0",
    });
  });

  it("fails to a fresh state (sessions 0 — prompt-blocked) on corrupt/legacy blobs", () => {
    const fresh = { sessions: 0, promptedAt: null, promptedVersion: null };
    expect(mod.parseReviewState(null)).toEqual(fresh);
    expect(mod.parseReviewState("not json")).toEqual(fresh);
    expect(mod.parseReviewState("[1,2]")).toEqual(fresh);
    expect(mod.parseReviewState('"str"')).toEqual(fresh);
    expect(mod.parseReviewState('{"sessions":"nine","promptedAt":"never","promptedVersion":9}')).toEqual(fresh);
  });

  it("sanitizes negative / fractional session counts", () => {
    expect(mod.parseReviewState('{"sessions":-3}').sessions).toBe(0);
    expect(mod.parseReviewState('{"sessions":6.9}').sessions).toBe(6);
  });
});

describe("shouldPromptReview (pure gates)", () => {
  const now = 1_800_000_000_000;
  const base = { sessions: 10, promptedAt: null, promptedVersion: null };

  it("blocks the first 5 sessions, allows from the 6th", () => {
    expect(mod.shouldPromptReview({ ...base, sessions: 0 }, now, "1.0")).toBe(false);
    expect(mod.shouldPromptReview({ ...base, sessions: 5 }, now, "1.0")).toBe(false);
    expect(mod.shouldPromptReview({ ...base, sessions: 6 }, now, "1.0")).toBe(true);
  });

  it("blocks a version already prompted, even after the 120-day window", () => {
    const state = { ...base, promptedAt: now - 200 * DAY, promptedVersion: "1.0" };
    expect(mod.shouldPromptReview(state, now, "1.0")).toBe(false);
  });

  it("blocks within 120 days, even on a new version", () => {
    const state = { ...base, promptedAt: now - 119 * DAY, promptedVersion: "0.9" };
    expect(mod.shouldPromptReview(state, now, "1.0")).toBe(false);
  });

  it("allows only when BOTH cooldowns pass: new version AND >120 days", () => {
    const state = { ...base, promptedAt: now - 121 * DAY, promptedVersion: "0.9" };
    expect(mod.shouldPromptReview(state, now, "1.0")).toBe(true);
  });
});

describe("attemptReview", () => {
  it("prompts when every gate passes: requests, persists the marker, tracks the trigger", async () => {
    seed();
    await mod.attemptReview("goal_completed");
    expect(storeReviewMock.requestReview).toHaveBeenCalledTimes(1);
    expect(trackEventMock).toHaveBeenCalledWith("review_prompted", { trigger: "goal_completed" });
    const state = persisted();
    expect(state?.promptedVersion).toBe("1.2.3");
    expect(typeof state?.promptedAt).toBe("number");
    expect(state?.sessions).toBe(10); // session count untouched
  });

  it("never prompts in the first 5 sessions", async () => {
    seed({ sessions: 5 });
    await mod.attemptReview("goal_completed");
    expect(storeReviewMock.requestReview).not.toHaveBeenCalled();
    expect(trackEventMock).not.toHaveBeenCalled();
    expect(persisted()?.promptedAt).toBeNull();
  });

  it("prompts at most once per app version (second attempt is a no-op)", async () => {
    seed();
    await mod.attemptReview("goal_completed");
    await mod.attemptReview("weekly_win_viewed");
    expect(storeReviewMock.requestReview).toHaveBeenCalledTimes(1);
  });

  it("respects the 120-day window across versions", async () => {
    seed({ promptedAt: Date.now() - 100 * DAY, promptedVersion: "0.9.0" });
    await mod.attemptReview("goal_completed");
    expect(storeReviewMock.requestReview).not.toHaveBeenCalled();
  });

  it("prompts again once BOTH the 120 days and a version bump have passed", async () => {
    seed({ promptedAt: Date.now() - 121 * DAY, promptedVersion: "0.9.0" });
    await mod.attemptReview("goal_completed");
    expect(storeReviewMock.requestReview).toHaveBeenCalledTimes(1);
  });

  it("is a no-op when the platform review card is unavailable", async () => {
    seed();
    storeReviewMock.isAvailableAsync.mockResolvedValue(false);
    await mod.attemptReview("goal_completed");
    expect(storeReviewMock.requestReview).not.toHaveBeenCalled();
    expect(persisted()?.promptedAt).toBeNull(); // marker NOT burned
  });

  it("treats a corrupt persisted blob as prompt-blocked (fail closed)", async () => {
    store.set(KEY, "{{{");
    await mod.attemptReview("goal_completed");
    expect(storeReviewMock.requestReview).not.toHaveBeenCalled();
  });

  it("suppresses prompts within 10s of an error surface, then recovers", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    seed();
    mod.noteErrorShown();
    await mod.attemptReview("goal_completed");
    expect(storeReviewMock.requestReview).not.toHaveBeenCalled();

    vi.setSystemTime(1_800_000_000_000 + mod.ERROR_QUIET_MS + 1);
    await mod.attemptReview("goal_completed");
    expect(storeReviewMock.requestReview).toHaveBeenCalledTimes(1);
  });

  it("never rejects: storage read failure", async () => {
    seed();
    const SecureStore = await import("expo-secure-store");
    vi.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(new Error("keychain busy"));
    await expect(mod.attemptReview("goal_completed")).resolves.toBeUndefined();
    expect(storeReviewMock.requestReview).not.toHaveBeenCalled();
  });

  it("never rejects: isAvailableAsync failure", async () => {
    seed();
    storeReviewMock.isAvailableAsync.mockRejectedValue(new Error("native module missing"));
    await expect(mod.attemptReview("goal_completed")).resolves.toBeUndefined();
    expect(storeReviewMock.requestReview).not.toHaveBeenCalled();
  });

  it("never rejects: requestReview failure (marker already burned — safe direction)", async () => {
    seed();
    storeReviewMock.requestReview.mockRejectedValue(new Error("OS said no"));
    await expect(mod.attemptReview("goal_completed")).resolves.toBeUndefined();
    expect(persisted()?.promptedVersion).toBe("1.2.3");
  });

  it("two overlapping trigger calls produce a single prompt", async () => {
    seed();
    await Promise.all([mod.attemptReview("goal_completed"), mod.attemptReview("weekly_win_viewed")]);
    expect(storeReviewMock.requestReview).toHaveBeenCalledTimes(1);
  });

  it("maybeRequestReview is fire-and-forget (returns void synchronously)", () => {
    seed();
    expect(mod.maybeRequestReview("goal_completed")).toBeUndefined();
  });
});

describe("recordAppSession", () => {
  it("increments from an empty store", async () => {
    await mod.recordAppSession();
    await mod.recordAppSession();
    expect(persisted()?.sessions).toBe(2);
  });

  it("preserves prompt markers while counting", async () => {
    seed({ sessions: 3, promptedAt: 42, promptedVersion: "1.0.0" });
    await mod.recordAppSession();
    expect(persisted()).toEqual({ sessions: 4, promptedAt: 42, promptedVersion: "1.0.0" });
  });

  it("never throws on storage failure", async () => {
    const SecureStore = await import("expo-secure-store");
    vi.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error("keychain busy"));
    await expect(mod.recordAppSession()).resolves.toBeUndefined();
  });
});
