/**
 * log-client: handled client errors must become Sentry Issues.
 *
 * REGRESSION: the server logger no-ops its Sentry forward in the browser, and
 * Sentry's browser SDK only auto-captures UNHANDLED errors — so every graceful
 * `catch` was invisible. logClientError closes that. These tests pin: it calls
 * Sentry.captureException with the call-site event + module as tags, wraps a
 * non-Error value in a synthetic Error, and always emits a console line even if
 * the Sentry import fails.
 */

import { logClientError } from "@/lib/log-client";

const mockCapture = jest.fn();
// logClientError routes through lib/sentry-client's ensureSentryClient, which
// dynamic-imports the SDK and calls init() before handing it back — the mock
// must provide init (and replayIntegration for product-surface paths) or the
// loader resolves null and capture is skipped.
jest.mock("@sentry/nextjs", () => ({
  init: jest.fn(),
  replayIntegration: jest.fn(() => ({ name: "Replay" })),
  captureException: (...args: unknown[]) => mockCapture(...args),
}));

describe("logClientError", () => {
  let consoleErr: jest.SpyInstance;
  beforeEach(() => {
    jest.clearAllMocks();
    consoleErr = jest.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => consoleErr.mockRestore());

  // logClientError forwards to Sentry inside a fire-and-forget async IIFE, so
  // let microtasks drain before asserting.
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it("captures an Error with evt + module tags", async () => {
    const err = new Error("boom");
    logClientError("budget.cover_failed", err, { module: "budget.cover" });
    await flush();

    expect(mockCapture).toHaveBeenCalledTimes(1);
    const [captured, ctx] = mockCapture.mock.calls[0]!;
    expect(captured).toBe(err);
    expect(ctx).toMatchObject({
      level: "error",
      tags: { evt: "budget.cover_failed", module: "budget.cover" },
    });
  });

  it("wraps a non-Error value in a synthetic Error and keeps the original in extra", async () => {
    logClientError("x.failed", { code: "E_NOPE" });
    await flush();

    const [captured, ctx] = mockCapture.mock.calls[0]!;
    expect(captured).toBeInstanceOf(Error);
    expect((captured as Error).name).toBe("LoggedClientError");
    expect((ctx as { extra: { originalErr: string } }).extra.originalErr).toContain("E_NOPE");
  });

  it("always emits a console.error line (the dev / Sentry-disabled surface)", async () => {
    logClientError("a.b_failed", new Error("nope"), { module: "a.b" });
    await flush();

    expect(consoleErr).toHaveBeenCalledTimes(1);
    const line = JSON.parse(consoleErr.mock.calls[0]![0] as string);
    expect(line).toMatchObject({ lvl: "error", evt: "a.b_failed", module: "a.b" });
  });

  it("does not throw when extra fields are present", () => {
    expect(() =>
      logClientError("c.d_failed", new Error("x"), { module: "c.d", userId: "u1", attempt: 2 }),
    ).not.toThrow();
  });
});
