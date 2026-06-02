/**
 * GET /api/mobile/version — soft + hard upgrade gate for native apps.
 *
 *   1. Public (no auth required)
 *   2. 400 on missing/invalid platform
 *   3. Defaults when KV has nothing (fresh deploy doesn't block users)
 *   4. blocked=true when caller < minimum; updateAvailable=true when caller < latest
 *   5. Malformed KV JSON falls back to defaults (never 500)
 *   6. mobile:maintenance=1 surfaces { maintenance: true }
 *   7. mobile:version:message surfaces { message: "..." }
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

beforeEach(() => {
  jest.clearAllMocks();
  env.KV_CACHE.get.mockResolvedValue(null);
});

function req(qs: string): NextRequest {
  return new NextRequest("http://localhost/api/mobile/version" + qs);
}

describe("GET /api/mobile/version", () => {
  it("400 when platform query is missing", async () => {
    const { GET } = await import("@/app/api/mobile/version/route");
    expect((await GET(req(""))).status).toBe(400);
  });

  it("400 when platform is not ios/android", async () => {
    const { GET } = await import("@/app/api/mobile/version/route");
    expect((await GET(req("?platform=blackberry"))).status).toBe(400);
  });

  it("400 when version is malformed", async () => {
    const { GET } = await import("@/app/api/mobile/version/route");
    expect((await GET(req("?platform=ios&version=v1.2"))).status).toBe(400);
  });

  it("returns conservative defaults when KV is empty (no block, no update)", async () => {
    const { GET } = await import("@/app/api/mobile/version/route");
    const res = await GET(req("?platform=ios&version=1.0.0"));
    expect(res.status).toBe(200);
    const json = await res.json() as Record<string, unknown>;
    expect(json.blocked).toBe(false);
    expect(json.updateAvailable).toBe(false);
    expect(json.storeUrl).toContain("apps.apple.com");
  });

  it("blocked=true when caller version < minimum", async () => {
    env.KV_CACHE.get.mockImplementation((key: string) => {
      if (key === "mobile:version:ios") return Promise.resolve(JSON.stringify({
        minimum: "1.2.0", latest: "1.4.1", storeUrl: "https://x",
      }));
      return Promise.resolve(null);
    });
    const { GET } = await import("@/app/api/mobile/version/route");
    const res = await GET(req("?platform=ios&version=1.1.9"));
    const json = await res.json() as Record<string, unknown>;
    expect(json.blocked).toBe(true);
    expect(json.updateAvailable).toBe(true);
  });

  it("updateAvailable=true (but not blocked) when minimum <= caller < latest", async () => {
    env.KV_CACHE.get.mockImplementation((key: string) =>
      Promise.resolve(key === "mobile:version:android"
        ? JSON.stringify({ minimum: "1.0.0", latest: "1.4.0", storeUrl: "https://x" })
        : null));
    const { GET } = await import("@/app/api/mobile/version/route");
    const json = await (await GET(req("?platform=android&version=1.2.0"))).json() as Record<string, unknown>;
    expect(json.blocked).toBe(false);
    expect(json.updateAvailable).toBe(true);
  });

  it("caller at latest: nothing blocked, nothing to update", async () => {
    env.KV_CACHE.get.mockImplementation((key: string) =>
      Promise.resolve(key === "mobile:version:ios"
        ? JSON.stringify({ minimum: "1.0.0", latest: "1.4.0", storeUrl: "https://x" })
        : null));
    const { GET } = await import("@/app/api/mobile/version/route");
    const json = await (await GET(req("?platform=ios&version=1.4.0"))).json() as Record<string, unknown>;
    expect(json.blocked).toBe(false);
    expect(json.updateAvailable).toBe(false);
  });

  it("malformed KV JSON falls back to defaults (never 500)", async () => {
    env.KV_CACHE.get.mockImplementation((key: string) =>
      Promise.resolve(key === "mobile:version:ios" ? "{not json" : null));
    const { GET } = await import("@/app/api/mobile/version/route");
    const res = await GET(req("?platform=ios&version=1.0.0"));
    expect(res.status).toBe(200);
  });

  it("surfaces maintenance flag when mobile:maintenance is '1'", async () => {
    env.KV_CACHE.get.mockImplementation((key: string) =>
      Promise.resolve(key === "mobile:maintenance" ? "1" : null));
    const { GET } = await import("@/app/api/mobile/version/route");
    const json = await (await GET(req("?platform=ios"))).json() as Record<string, unknown>;
    expect(json.maintenance).toBe(true);
  });

  it("surfaces an admin banner message when mobile:version:message is set", async () => {
    env.KV_CACHE.get.mockImplementation((key: string) =>
      Promise.resolve(key === "mobile:version:message" ? "Scheduled downtime Sunday 2-4am UTC." : null));
    const { GET } = await import("@/app/api/mobile/version/route");
    const json = await (await GET(req("?platform=android"))).json() as Record<string, unknown>;
    expect(json.message).toBe("Scheduled downtime Sunday 2-4am UTC.");
  });

  it("can be called without a `version` query — returns defaults with blocked=false", async () => {
    env.KV_CACHE.get.mockImplementation((key: string) =>
      Promise.resolve(key === "mobile:version:ios"
        ? JSON.stringify({ minimum: "1.0.0", latest: "1.4.0", storeUrl: "https://x" })
        : null));
    const { GET } = await import("@/app/api/mobile/version/route");
    const json = await (await GET(req("?platform=ios"))).json() as Record<string, unknown>;
    expect(json.blocked).toBe(false);
    expect(json.updateAvailable).toBe(false);
    expect(json.minimum).toBe("1.0.0");
  });
});
