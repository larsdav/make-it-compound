/**
 * Tests for lib/ai/gateway.ts
 *
 * aiRunGatewayOpts — pure function, no mocks needed
 * aiGatewayFetch   — needs env mock + fetch mock
 */

import { aiRunGatewayOpts } from "@/lib/ai/gateway";

jest.mock("@/lib/cf-context", () => ({
  getEnvAsync: jest.fn().mockResolvedValue({
    AI_GATEWAY_URL: "https://gateway.example.com/v1/acct/gw",
  }),
}));

describe("aiRunGatewayOpts", () => {
  it("returns a gateway object with the hardcoded id", () => {
    const opts = aiRunGatewayOpts("categorize");
    expect(opts.gateway.id).toBe("make-it-compound");
  });

  it("sets metadata.feature to the provided feature name", () => {
    const opts = aiRunGatewayOpts("budget_analysis");
    expect(opts.gateway.metadata.feature).toBe("budget_analysis");
  });

  it("defaults cacheTtl to 86400 seconds (24h)", () => {
    const opts = aiRunGatewayOpts("some_feature");
    expect(opts.gateway.cacheTtl).toBe(86_400);
    expect(opts.gateway.skipCache).toBe(false);
  });

  it("custom cacheTtlSec overrides the default", () => {
    const opts = aiRunGatewayOpts("insights", 3600);
    expect(opts.gateway.cacheTtl).toBe(3600);
    expect(opts.gateway.skipCache).toBe(false);
  });

  it("cacheTtlSec=0 sets skipCache:true", () => {
    const opts = aiRunGatewayOpts("realtime", 0);
    expect(opts.gateway.skipCache).toBe(true);
    expect(opts.gateway.cacheTtl).toBe(0);
  });
});

describe("aiGatewayFetch", () => {
  beforeEach(() => fetchMock.resetMocks());

  it("calls the constructed gateway URL", async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ id: "msg_123" }));
    const { aiGatewayFetch } = await import("@/lib/ai/gateway");
    await aiGatewayFetch("anthropic", "/v1/messages", { method: "POST" });
    const [url] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("anthropic");
    expect(String(url)).toContain("/v1/messages");
  });

  it("prefixes path with / if missing", async () => {
    fetchMock.mockResponseOnce("{}");
    const { aiGatewayFetch } = await import("@/lib/ai/gateway");
    await aiGatewayFetch("workers-ai", "v1/run");
    const [url] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("/v1/run");
  });

  it("sets cf-aig-metadata header when feature is provided", async () => {
    fetchMock.mockResponseOnce("{}");
    const { aiGatewayFetch } = await import("@/lib/ai/gateway");
    await aiGatewayFetch("openai", "/chat/completions", { feature: "nudge" });
    const [, init] = fetchMock.mock.calls[0]!;
    const headers = init?.headers as Headers;
    const meta = headers.get("cf-aig-metadata");
    expect(meta).toContain("nudge");
  });

  it("does not set cf-aig-metadata when feature is absent", async () => {
    fetchMock.mockResponseOnce("{}");
    const { aiGatewayFetch } = await import("@/lib/ai/gateway");
    await aiGatewayFetch("anthropic", "/v1/messages");
    const [, init] = fetchMock.mock.calls[0]!;
    const headers = init?.headers as Headers;
    expect(headers.has("cf-aig-metadata")).toBe(false);
  });
});
