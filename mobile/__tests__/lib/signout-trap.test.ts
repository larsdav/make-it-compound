/**
 * Sign-out crash trap: arming replaces the RN global error handler with one
 * that reports through our API and SWALLOWS the fatal (the 2026-07-27 iOS
 * sign-out abort); disarming restores the previous handler exactly.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const diagnosticMock = vi.fn().mockResolvedValue({ ok: true });
const sentryMock = vi.fn();
vi.mock("@sentry/react-native", () => ({
  captureException: (...args: unknown[]) => sentryMock(...args),
}));
vi.mock("../../lib/api", () => ({
  api: { mobile: { diagnostic: (...args: unknown[]) => diagnosticMock(...args) } },
}));
vi.mock("expo-constants", () => ({
  default: { expoConfig: { ios: { buildNumber: "67" }, android: { versionCode: 67 } } },
}));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

import { armSignOutTrap, disarmSignOutTrap, signOutTrapStep } from "../../lib/signout-trap";

type Handler = (error: unknown, isFatal?: boolean) => void;

let currentHandler: Handler;
const originalHandler: Handler = vi.fn();

beforeEach(() => {
  currentHandler = originalHandler;
  (globalThis as { ErrorUtils?: unknown }).ErrorUtils = {
    getGlobalHandler: () => currentHandler,
    setGlobalHandler: (h: Handler) => {
      currentHandler = h;
    },
  };
  diagnosticMock.mockClear();
  sentryMock.mockClear();
});

afterEach(() => {
  disarmSignOutTrap();
  delete (globalThis as { ErrorUtils?: unknown }).ErrorUtils;
});

describe("signout-trap", () => {
  it("swallows a fatal while armed and reports it with the step breadcrumb", async () => {
    armSignOutTrap();
    signOutTrapStep("supabase-signout");
    expect(currentHandler).not.toBe(originalHandler);

    currentHandler(new Error("boom from native callback"), true);
    // report() is async — let the dynamic imports + POST settle.
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    // The previous (crashing) handler must NOT have been invoked.
    expect(originalHandler).not.toHaveBeenCalled();
    expect(sentryMock).toHaveBeenCalledTimes(1);
    expect(diagnosticMock).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "signout_fatal",
        message: "Error: boom from native callback",
        step: "supabase-signout",
        build: "67",
        platform: "ios",
      }),
    );
  });

  it("disarm restores the exact previous handler", () => {
    armSignOutTrap();
    disarmSignOutTrap();
    expect(currentHandler).toBe(originalHandler);
  });

  it("survives a failing report without throwing", async () => {
    diagnosticMock.mockRejectedValueOnce(new Error("offline"));
    armSignOutTrap();
    expect(() => currentHandler(new Error("x"), true)).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
  });

  it("is a no-op without RN ErrorUtils (plain node)", () => {
    delete (globalThis as { ErrorUtils?: unknown }).ErrorUtils;
    expect(() => {
      armSignOutTrap();
      disarmSignOutTrap();
    }).not.toThrow();
  });
});
