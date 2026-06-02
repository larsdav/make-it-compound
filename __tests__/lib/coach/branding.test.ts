/**
 * Tests for lib/coach/branding.ts.
 *
 * Validates the Pro-plan gate (white-label is Pro-only; downgraded coaches
 * keep their data but it's not surfaced to clients) and the input shape.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const getCoachSubscriptionState = jest.fn();
jest.mock("@/lib/coach/billing", () => ({
  getCoachSubscriptionState: (...args: unknown[]) => getCoachSubscriptionState(...args),
}));

import { saveBranding, getBrandingForClient } from "@/lib/coach/branding";

beforeEach(() => {
  jest.clearAllMocks();
  env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

describe("saveBranding", () => {
  it("blocks non-Pro coaches at the server", async () => {
    getCoachSubscriptionState.mockResolvedValue({ hasActive: true, plan: "growth" });
    const res = await saveBranding({ coachId: "c", brandColor: "#085041" });
    expect(res.ok).toBe(false);
    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
  });

  it("rejects malformed hex color even for Pro coaches", async () => {
    getCoachSubscriptionState.mockResolvedValue({ hasActive: true, plan: "pro" });
    const res = await saveBranding({ coachId: "c", brandColor: "green" });
    expect(res.ok).toBe(false);
  });

  it("rejects taglines past max length", async () => {
    getCoachSubscriptionState.mockResolvedValue({ hasActive: true, plan: "pro" });
    const res = await saveBranding({ coachId: "c", brandTagline: "x".repeat(81) });
    expect(res.ok).toBe(false);
  });

  it("writes for Pro coaches with a valid payload", async () => {
    getCoachSubscriptionState.mockResolvedValue({ hasActive: true, plan: "pro" });
    const res = await saveBranding({ coachId: "c", brandColor: "#085041", brandTagline: "Confidence with cash" });
    expect(res.ok).toBe(true);
    expect(env.DB_CORE._stmt.run).toHaveBeenCalled();
  });
});

describe("getBrandingForClient", () => {
  it("returns null when client has no active coach connection", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce(null);
    const res = await getBrandingForClient("u");
    expect(res).toBeNull();
  });

  it("returns null when the connected coach is not on Pro", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ coach_id: "c" });
    getCoachSubscriptionState.mockResolvedValue({ hasActive: true, plan: "starter" });
    const res = await getBrandingForClient("u");
    expect(res).toBeNull();
  });

  it("returns branding for clients of Pro coaches", async () => {
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce({ coach_id: "c" })
      .mockResolvedValueOnce({ display_name: "Pat", brand_logo_r2_key: null, brand_color: "#085041", brand_tagline: "Build wealth" });
    getCoachSubscriptionState.mockResolvedValue({ hasActive: true, plan: "pro" });
    const res = await getBrandingForClient("u");
    expect(res?.brandColor).toBe("#085041");
  });
});
