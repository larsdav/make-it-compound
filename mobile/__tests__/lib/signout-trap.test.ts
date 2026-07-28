/**
 * Sign-out crash trap v2: arming replaces the RN global error handler with
 * one that reports over a BARE fetch (never the api client — the fatal may
 * live inside supabase internals) and SWALLOWS the fatal (the 2026-07-27 iOS
 * sign-out abort); disarming restores the previous handler exactly. Inert
 * without RN ErrorUtils so plain-node imports never fire network calls.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sentryMock = vi.fn();
vi.mock("@sentry/react-native", () => ({
  captureException: (...args: unknown[]) => sentryMock(...args),
}));
vi.mock("../../lib/supabase", () => ({
  getAccessToken: vi.fn().mockResolvedValue("bearer-at-arm-time"),
}));
vi.mock("expo-constants", () => ({
  default: { expoConfig: { ios: { buildNumber: "67" }, android: { versionCode: 67 } } },
}));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

import { armSignOutTrap, disarmSignOutTrap, reportSignOutHang, signOutTrapStep } from "../../lib/signout-trap";

type Handler = (error: unknown, isFatal?: boolean) => void;

let currentHandler: Handler;
const originalHandler: Handler = vi.fn();
const fetchMock = vi.fn().mockResolvedValue({ ok: true });

const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => {
  currentHandler = originalHandler;
  (globalThis as { ErrorUtils?: unknown }).ErrorUtils = {
    getGlobalHandler: () => currentHandler,
    setGlobalHandler: (h: Handler) => {
      currentHandler = h;
    },
  };
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  sentryMock.mockClear();
});

afterEach(() => {
  disarmSignOutTrap();
  vi.unstubAllGlobals();
  delete (globalThis as { ErrorUtils?: unknown }).ErrorUtils;
});

function sentBodies(): Array<Record<string, unknown>> {
  return fetchMock.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string));
}

describe("signout-trap v2", () => {
  it("swallows a fatal while armed and reports it over bare fetch with the arm-time bearer", async () => {
    armSignOutTrap();
    await flush(); // token capture + begin beacon
    signOutTrapStep("supabase-signout");
    expect(currentHandler).not.toBe(originalHandler);

    currentHandler(new Error("boom from native callback"), true);
    await flush();

    // The previous (crashing) handler must NOT have been invoked.
    expect(originalHandler).not.toHaveBeenCalled();
    expect(sentryMock).toHaveBeenCalledTimes(1);

    const fatal = sentBodies().find((b) => b.kind === "signout_fatal");
    expect(fatal).toMatchObject({
      kind: "signout_fatal",
      message: "Error: boom from native callback",
      step: "supabase-signout",
      build: "67",
      platform: "ios",
    });
    // Bearer captured at arm time rides every beacon — the reporter must not
    // touch getAccessToken() at crash time.
    const [, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1]!;
    expect((init as RequestInit).headers).toMatchObject({ Authorization: "Bearer bearer-at-arm-time" });
  });

  it("emits begin / step / hang beacons", async () => {
    armSignOutTrap();
    await flush();
    signOutTrapStep("push-cleanup");
    reportSignOutHang("supabase-signout");
    await flush();

    const kinds = sentBodies().map((b) => b.kind);
    expect(kinds).toContain("signout_begin");
    expect(kinds).toContain("signout_step");
    expect(kinds).toContain("signout_hang");
  });

  it("disarm restores the exact previous handler", () => {
    armSignOutTrap();
    disarmSignOutTrap();
    expect(currentHandler).toBe(originalHandler);
  });

  it("survives a failing beacon fetch without throwing", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    armSignOutTrap();
    await flush();
    expect(() => currentHandler(new Error("x"), true)).not.toThrow();
    await flush();
  });

  it("is fully inert without RN ErrorUtils (plain node)", async () => {
    delete (globalThis as { ErrorUtils?: unknown }).ErrorUtils;
    armSignOutTrap();
    signOutTrapStep("push-cleanup");
    reportSignOutHang("x");
    disarmSignOutTrap();
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
