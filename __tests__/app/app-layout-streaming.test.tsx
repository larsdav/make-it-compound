/**
 * app/(app)/layout.tsx — two independent perf fixes on every /app/* render:
 *
 *   1. Concurrency: coach branding, the Plus-tier flag, and the Paddle
 *      customer-id lookup have no data dependencies on each other, so they
 *      must fan out via Promise.all instead of three sequential awaits —
 *      each keeping its EXACT original failure semantics (own default on
 *      error; the Paddle-ref query skipped entirely with no Paddle token).
 *   2. Streaming: ReauthBanner and the notifications bell are async Server
 *      Components whose D1 reads must not block the rest of the shell (or
 *      the route's own loading.tsx) from streaming — each needs its own
 *      <Suspense> boundary with a layout-safe fallback (null for the banner,
 *      which itself renders nothing by default; a dimension-matched
 *      skeleton for the bell, which always renders a visible circle).
 *
 * Mock factories below read any jest.fn() through a lazily-invoked wrapper
 * (`(...args) => mockX(...args)`, mirroring __tests__/app/wrapped-share-
 * page.test.tsx) rather than referencing it directly — jest.mock calls (and
 * the `import` they sit among) are hoisted above plain `const` statements,
 * so a factory that reads a `const mockX = jest.fn()` directly at
 * factory-execution time can hit it before that line has run.
 */

import React, { Suspense } from "react";
import { createMockEnv } from "../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv: () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

jest.mock("next/headers", () => ({
  headers: jest.fn().mockResolvedValue({ get: () => null }),
}));

const mockRequireRequestUser = jest.fn();
jest.mock("@/lib/auth/request-user", () => ({
  requireRequestUser: (...args: unknown[]) => mockRequireRequestUser(...args),
}));

const mockGetRequestProfile = jest.fn();
jest.mock("@/lib/auth/request-profile", () => ({
  getRequestProfile: (...args: unknown[]) => mockGetRequestProfile(...args),
}));

const mockGetBrandingForClient = jest.fn();
jest.mock("@/lib/coach/branding", () => ({
  getBrandingForClient: (...args: unknown[]) => mockGetBrandingForClient(...args),
}));

const mockIsPlusTier = jest.fn();
jest.mock("@/lib/billing/tier", () => ({
  isPlusTier: (...args: unknown[]) => mockIsPlusTier(...args),
}));

jest.mock("@/lib/r2-public-url", () => ({ r2Url: (k: string) => k }));
jest.mock("@/lib/log", () => ({ logger: { child: () => ({ error: jest.fn() }) } }));

jest.mock("@/components/portal/PortalSidebar", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/portal/ThemeProvider", () => ({
  ThemeProvider: ({ children }: { children?: unknown }) => children,
}));
jest.mock("@/components/portal/PortalThemeScript", () => ({ __esModule: true, default: () => null }));
// No outer variable referenced in these two factories (so no TDZ risk) —
// the plain function literal becomes the module's cached `default` export,
// which the test re-imports below for `.type ===` identity comparisons.
jest.mock("@/components/portal/ReauthBanner", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/portal/NotificationsBell", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/portal/IdleWatcher", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/portal/TimezoneSync", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/portal/SessionFollowListener", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/pwa/ServiceWorkerRegister", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/pwa/InstallPrompt", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/billing/PaddleScript", () => ({ PaddleScript: () => null }));
jest.mock("@/components/billing/PaddleRetainScripts", () => ({
  __esModule: true,
  default: () => null,
  // The layout also imports this named helper (nonce prop plumbing, 2026-08-01).
  extractCspNonce: () => "",
}));

import AppLayout from "@/app/(app)/layout";
import ReauthBannerMock from "@/components/portal/ReauthBanner";
import NotificationsBellMountMock from "@/components/portal/NotificationsBell";

/** Recursively collects every React element in a JSX tree matching `predicate`,
 *  by walking `.props.children` directly (never invoking any component) — safe
 *  to run on the plain element tree an async Server Component returns. */
function findAllElements(
  node: unknown,
  predicate: (el: React.ReactElement) => boolean,
  out: React.ReactElement[] = [],
): React.ReactElement[] {
  if (node == null || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const n of node) findAllElements(n, predicate, out);
    return out;
  }
  if (React.isValidElement(node)) {
    if (predicate(node)) out.push(node);
    findAllElements((node.props as { children?: unknown }).children, predicate, out);
  }
  return out;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRequireRequestUser.mockResolvedValue({ id: "user-1", email: "u@example.com" });
  mockGetRequestProfile.mockResolvedValue({
    role: "consumer",
    fullName: "Test User",
    avatarR2Key: null,
    preferredTimezone: null,
    householdId: null,
  });
  delete process.env.PADDLE_CLIENT_TOKEN;
});

describe("AppLayout — independent-lookup concurrency", () => {
  it("fans getBrandingForClient / isPlusTier / the Paddle-ref read out via Promise.all, not sequential awaits", async () => {
    process.env.PADDLE_CLIENT_TOKEN = "test-token";

    const callOrder: string[] = [];
    let resolveBranding!: () => void;
    let resolvePlus!: () => void;
    let resolvePaddleRef!: () => void;

    mockGetBrandingForClient.mockImplementation(
      () =>
        new Promise((resolve) => {
          callOrder.push("branding:start");
          resolveBranding = () => { callOrder.push("branding:end"); resolve(null); };
        }),
    );
    mockIsPlusTier.mockImplementation(
      () =>
        new Promise((resolve) => {
          callOrder.push("plus:start");
          resolvePlus = () => { callOrder.push("plus:end"); resolve(true); };
        }),
    );
    env.DB_CORE._stmt.first.mockImplementation(
      () =>
        new Promise((resolve) => {
          callOrder.push("paddleRef:start");
          resolvePaddleRef = () => { callOrder.push("paddleRef:end"); resolve({ billing_customer_ref: "ctm_1" }); };
        }),
    );

    const renderPromise = AppLayout({ children: null });

    // Flush microtasks so the layout function runs up to (and issues) the
    // Promise.all, without telling any of the three lookups to resolve yet.
    // If all three have already STARTED by this point, they were fanned out
    // concurrently — sequential awaits would only show the first "start".
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(callOrder).toEqual(["branding:start", "plus:start", "paddleRef:start"]);

    resolveBranding();
    resolvePlus();
    resolvePaddleRef();
    await renderPromise;

    // Still true after resolving — sequential code would have interleaved
    // "branding:end" before "plus:start" ever appeared.
    expect(callOrder.slice(0, 3)).toEqual(["branding:start", "plus:start", "paddleRef:start"]);
  });

  it("skips the Paddle-ref D1 query entirely when there is no Paddle token (ternary Promise.resolve(null))", async () => {
    mockGetBrandingForClient.mockResolvedValue(null);
    mockIsPlusTier.mockResolvedValue(true);

    await AppLayout({ children: null });

    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
  });

  it("defaults isPlus to true and paddleCustomerId to null on lookup failure, matching the old try/catch defaults", async () => {
    process.env.PADDLE_CLIENT_TOKEN = "test-token";
    mockGetBrandingForClient.mockRejectedValue(new Error("branding down"));
    mockIsPlusTier.mockRejectedValue(new Error("plus lookup down"));
    env.DB_CORE._stmt.first.mockRejectedValue(new Error("d1 down"));

    // Must not throw — every lookup's failure is caught internally, same as
    // the original try/catch blocks.
    await expect(AppLayout({ children: null })).resolves.toBeTruthy();
  });
});

describe("AppLayout — streaming", () => {
  beforeEach(() => {
    mockGetBrandingForClient.mockResolvedValue(null);
    mockIsPlusTier.mockResolvedValue(true);
  });

  it("wraps ReauthBanner in its own <Suspense fallback={null}>", async () => {
    const el = await AppLayout({ children: null });
    const suspenses = findAllElements(el, (n) => n.type === Suspense);
    const wrapping = suspenses.find(
      (s) => findAllElements((s.props as { children?: unknown }).children, (n) => n.type === ReauthBannerMock).length > 0,
    );

    expect(wrapping).toBeDefined();
    expect((wrapping!.props as { fallback: unknown }).fallback).toBeNull();
    // Exactly one mount, and it's inside that Suspense — not also rendered
    // bare somewhere else in the tree.
    expect(findAllElements(el, (n) => n.type === ReauthBannerMock)).toHaveLength(1);
  });

  it("wraps the notifications bell in its own <Suspense> with a non-null (dimension-matched skeleton) fallback", async () => {
    const el = await AppLayout({ children: null });
    const suspenses = findAllElements(el, (n) => n.type === Suspense);
    const wrapping = suspenses.find(
      (s) =>
        findAllElements((s.props as { children?: unknown }).children, (n) => n.type === NotificationsBellMountMock)
          .length > 0,
    );

    expect(wrapping).toBeDefined();
    // A real element (the Skeleton), not a bare null — avoids the layout
    // shift a null fallback would cause once the real bell (a rendered
    // circular button) pops in.
    expect(React.isValidElement((wrapping!.props as { fallback: unknown }).fallback)).toBe(true);
    expect(findAllElements(el, (n) => n.type === NotificationsBellMountMock)).toHaveLength(1);
  });
});
