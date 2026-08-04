/**
 * Deployment-skew detection for Server Action calls
 * (lib/errors/stale-deployment.ts).
 *
 * Why this is pinned: a tab loaded before a deploy posts Server Action ids
 * the new worker doesn't have, Next rejects the call with an
 * `UnrecognizedActionError`, and retrying can NEVER succeed — only a reload
 * can. The prod incident (2026-08-03, /app/subscriptions attention-card
 * dismissals) surfaced as "Couldn't save the dismissal. Please try again.",
 * which is wrong advice. These tests lock in that
 *   (a) skew is detected even when the prototype chain is lost,
 *   (b) the skew toast tells the user to reload and never auto-dismisses,
 *   (c) ordinary failures keep the call site's own copy.
 */

class UnrecognizedActionError extends Error {
  constructor(...args: ConstructorParameters<typeof Error>) {
    super(...args);
    this.name = "UnrecognizedActionError";
  }
}

jest.mock("next/navigation", () => ({
  // Mirrors Next's real predicate: an `instanceof` check, so an error that
  // crossed a boundary and lost its prototype does NOT match here.
  unstable_isUnrecognizedActionError: (e: unknown) => e instanceof UnrecognizedActionError,
}));

const toastError = jest.fn();
jest.mock("sonner", () => ({
  toast: { error: (m: string, o?: unknown) => toastError(m, o) },
}));

import {
  isStaleDeploymentError,
  toastActionError,
  toastStaleDeployment,
} from "@/lib/errors/stale-deployment";
import { GENERIC_ERRORS } from "@/lib/errors/messages";

beforeEach(() => {
  toastError.mockReset();
});

describe("isStaleDeploymentError", () => {
  it("detects Next's UnrecognizedActionError", () => {
    expect(isStaleDeploymentError(new UnrecognizedActionError('Server Action "40ab" was not found on the server.'))).toBe(true);
  });

  it("still detects it by name when the prototype chain is lost", () => {
    // e.g. re-thrown across a boundary that structured-clones the error
    const plain = Object.assign(new Error("nope"), { name: "UnrecognizedActionError" });
    expect(isStaleDeploymentError(plain)).toBe(true);
  });

  it("falls back to Next's predicate when the error carries no name", () => {
    const noName = new UnrecognizedActionError("gone");
    Object.defineProperty(noName, "name", { value: undefined });
    expect(isStaleDeploymentError(noName)).toBe(true);
  });

  it("does not match ordinary failures", () => {
    expect(isStaleDeploymentError(new Error("Failed to fetch"))).toBe(false);
    expect(isStaleDeploymentError(new TypeError("boom"))).toBe(false);
    expect(isStaleDeploymentError(undefined)).toBe(false);
    expect(isStaleDeploymentError(null)).toBe(false);
    expect(isStaleDeploymentError("UnrecognizedActionError")).toBe(false);
  });

  it("degrades to false instead of throwing when Next's predicate is missing", () => {
    // It runs inside a `catch` — throwing a second error over the first would
    // take the whole handler down (this is what broke AccountsManager's test
    // suite, whose next/navigation mock only stubs useRouter).
    const nav = jest.requireMock("next/navigation") as Record<string, unknown>;
    const real = nav.unstable_isUnrecognizedActionError;
    nav.unstable_isUnrecognizedActionError = undefined;
    try {
      expect(isStaleDeploymentError(new Error("boom"))).toBe(false);
    } finally {
      nav.unstable_isUnrecognizedActionError = real;
    }
  });
});

describe("toastStaleDeployment", () => {
  it("prompts a reload, never auto-dismisses, and never says 'try again'", () => {
    toastStaleDeployment();
    expect(toastError).toHaveBeenCalledTimes(1);
    const [message, opts] = toastError.mock.calls[0] as [string, { duration: number; action: { label: string } }];
    expect(message).toBe(GENERIC_ERRORS.staleDeployment);
    expect(message).not.toMatch(/try again/i);
    expect(opts.duration).toBe(Infinity);
    expect(opts.action.label).toBe("Reload");
  });

  it("collapses repeat prompts onto one toast id", () => {
    toastStaleDeployment();
    toastStaleDeployment();
    const ids = toastError.mock.calls.map((c) => (c[1] as { id: string }).id);
    expect(new Set(ids).size).toBe(1);
  });
});

describe("toastActionError", () => {
  it("swaps in the reload prompt for skew", () => {
    const shown = toastActionError(new UnrecognizedActionError("gone"), "Couldn't save the dismissal. Please try again.");
    expect(toastError).toHaveBeenCalledWith(GENERIC_ERRORS.staleDeployment, expect.anything());
    // Returns what was displayed so surfaces that ALSO render inline error
    // text (setServerError(toastActionError(...))) can't contradict the toast.
    expect(shown).toBe(GENERIC_ERRORS.staleDeployment);
  });

  it("keeps the call site's copy for a genuine failure", () => {
    const shown = toastActionError(new Error("D1_ERROR"), "Couldn't save the dismissal. Please try again.");
    expect(toastError).toHaveBeenCalledWith("Couldn't save the dismissal. Please try again.", undefined);
    expect(shown).toBe("Couldn't save the dismissal. Please try again.");
  });
});
