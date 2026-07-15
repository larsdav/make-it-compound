/**
 * Lazy client-side Sentry init (lib/sentry-client.ts + instrumentation-client.ts).
 *
 * REGRESSION (2026-07-15 page-weight change): the browser SDK (~170 KB gzip,
 * the largest chunk on every marketing page) moved from an eager static
 * import to a lazy dynamic import. These tests pin the load-bearing rules:
 *
 *   1. ensureSentryClient inits exactly once per page load (memoized).
 *   2. Replay mounts on product-surface paths only (or via explicit flag).
 *   3. Marketing pages do NOT load the SDK at boot; the first non-ignored
 *      window error triggers load + captures the triggering error.
 *   4. `ignoreErrors` noise — critically the per-page-load Next.js
 *      `isAbsoluteUrl` throw — must NOT trigger the download, or the deferral
 *      is defeated on every marketing view.
 *   5. A router transition into a product surface inits the SDK (with Replay).
 */

const mockInit = jest.fn();
const mockCapture = jest.fn();
const mockReplayIntegration = jest.fn(() => ({ name: "Replay" }));
const mockRouterStart = jest.fn();

jest.mock("@sentry/nextjs", () => ({
  init: mockInit,
  captureException: mockCapture,
  replayIntegration: mockReplayIntegration,
  captureRouterTransitionStart: mockRouterStart,
}));

const flush = () => new Promise((r) => setTimeout(r, 0));

function setPath(pathname: string) {
  window.history.pushState({}, "", pathname);
}

describe("ensureSentryClient", () => {
  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    setPath("/");
  });

  it("inits once and memoizes — a second call never re-inits", async () => {
    const { ensureSentryClient } = await import("@/lib/sentry-client");
    const first = await ensureSentryClient();
    const second = await ensureSentryClient();
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(mockInit).toHaveBeenCalledTimes(1);
  });

  it("mounts Replay on a product-surface path, not on marketing", async () => {
    setPath("/app/budget");
    const { ensureSentryClient } = await import("@/lib/sentry-client");
    await ensureSentryClient();
    expect(mockReplayIntegration).toHaveBeenCalledTimes(1);
    expect(mockInit.mock.calls[0]![0]).toMatchObject({ integrations: [{ name: "Replay" }] });
  });

  it("skips Replay on a marketing path unless explicitly requested", async () => {
    const { ensureSentryClient } = await import("@/lib/sentry-client");
    await ensureSentryClient();
    expect(mockReplayIntegration).not.toHaveBeenCalled();
    expect(mockInit.mock.calls[0]![0]).toMatchObject({ integrations: [] });
  });

  it("classifies product surfaces exactly (prefix segments, not substrings)", async () => {
    const { isProductSurfacePath } = await import("@/lib/sentry-client");
    for (const p of ["/app", "/app/budget", "/coach/clients", "/admin", "/auth/verify"]) {
      expect(isProductSurfacePath(p)).toBe(true);
    }
    for (const p of ["/", "/pricing", "/blog/apply-yourself", "/application", "/coaches"]) {
      expect(isProductSurfacePath(p)).toBe(false);
    }
  });
});

describe("instrumentation-client deferred marketing capture", () => {
  const DSN = "https://key@o0.ingest.sentry.io/1";

  // Each test imports a FRESH instrumentation-client module instance
  // (resetModules), but the previous instance's window listeners survive in
  // the shared jsdom window — track and detach them so a dispatch in one test
  // can't fan out to stale instances from earlier tests.
  let addedListeners: Array<[string, EventListenerOrEventListenerObject]> = [];
  let addSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    process.env.NEXT_PUBLIC_SENTRY_DSN = DSN;
    setPath("/");
    const origAdd = window.addEventListener.bind(window);
    addSpy = jest
      .spyOn(window, "addEventListener")
      .mockImplementation((type: string, cb: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
        addedListeners.push([type, cb]);
        origAdd(type, cb, opts);
      });
  });

  afterEach(() => {
    addSpy.mockRestore();
    for (const [type, cb] of addedListeners) window.removeEventListener(type, cb);
    addedListeners = [];
    delete process.env.NEXT_PUBLIC_SENTRY_DSN;
  });

  it("does not load the SDK at boot on a marketing page", async () => {
    await import("@/instrumentation-client");
    await flush();
    expect(mockInit).not.toHaveBeenCalled();
  });

  it("loads the SDK at boot on a product surface, with Replay", async () => {
    setPath("/app");
    await import("@/instrumentation-client");
    await flush();
    expect(mockInit).toHaveBeenCalledTimes(1);
    expect(mockReplayIntegration).toHaveBeenCalledTimes(1);
  });

  it("ignoreErrors noise (the isAbsoluteUrl page-load throw) never triggers the download", async () => {
    await import("@/instrumentation-client");
    // The REAL browser message shape, paren included — pins that the
    // ignoreErrors pattern tolerates the CJS-interop call form (a bare
    // /isAbsoluteUrl is not a function/ regex silently never matched it).
    window.dispatchEvent(
      new ErrorEvent("error", {
        error: new TypeError("(0 , _utils.isAbsoluteUrl) is not a function"),
        message: "TypeError: (0 , _utils.isAbsoluteUrl) is not a function",
      }),
    );
    await flush();
    expect(mockInit).not.toHaveBeenCalled();
    expect(mockCapture).not.toHaveBeenCalled();
  });

  it("a real unhandled error loads the SDK and captures the triggering error", async () => {
    await import("@/instrumentation-client");
    const boom = new Error("real breakage");
    window.dispatchEvent(new ErrorEvent("error", { error: boom, message: boom.message }));
    await flush();
    expect(mockInit).toHaveBeenCalledTimes(1);
    // Marketing deferral inits WITHOUT Replay.
    expect(mockReplayIntegration).not.toHaveBeenCalled();
    expect(mockCapture).toHaveBeenCalledWith(boom);
  });

  it("onRouterTransitionStart into a product surface inits the SDK with Replay", async () => {
    const mod = await import("@/instrumentation-client");
    mod.onRouterTransitionStart("/app/budget", "push");
    await flush();
    expect(mockInit).toHaveBeenCalledTimes(1);
    expect(mockReplayIntegration).toHaveBeenCalledTimes(1);
  });

  it("onRouterTransitionStart between marketing pages loads nothing", async () => {
    const mod = await import("@/instrumentation-client");
    mod.onRouterTransitionStart("/pricing", "push");
    await flush();
    expect(mockInit).not.toHaveBeenCalled();
  });

  it("forwards router transitions to the SDK once it is loaded", async () => {
    const mod = await import("@/instrumentation-client");
    mod.onRouterTransitionStart("/app", "push");
    await flush();
    mod.onRouterTransitionStart("/app/goals", "push");
    expect(mockRouterStart).toHaveBeenCalledWith("/app/goals", "push");
  });
});
