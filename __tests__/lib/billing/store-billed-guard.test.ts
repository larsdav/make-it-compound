/**
 * storeBilledGuard — the web-side half of single-writer-per-provider (0149):
 * every consumer billing route (checkout/cancel/resume/portal/change-plan/
 * pause) 409s with the STABLE code `store_billed` while the user's sub is
 * live and billed by an app store; lapsed store rows pass (web win-back).
 */

let firstResult: { billing_provider: string; status: string } | null = null;

const env = {
  DB_CORE: {
    prepare: (_sql: string) => ({
      bind: () => ({ first: async () => firstResult }),
    }),
  },
};

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

import { storeBilledGuard } from "@/lib/billing/store-billed-guard";

const bodyOf = async (res: Response) => (await res.json()) as { code?: string };

beforeEach(() => {
  firstResult = null;
});

describe("storeBilledGuard", () => {
  it.each(["active", "trialing", "past_due", "paused"])(
    "409s `store_billed` for a live apple row (%s)",
    async (status) => {
      firstResult = { billing_provider: "apple", status };
      const res = await storeBilledGuard("user-1");
      expect(res).not.toBeNull();
      expect(res!.status).toBe(409);
      expect((await bodyOf(res!)).code).toBe("store_billed");
    },
  );

  it("covers future providers by construction (anything non-paddle)", async () => {
    firstResult = { billing_provider: "google", status: "active" };
    const res = await storeBilledGuard("user-1");
    expect(res?.status).toBe(409);
  });

  it("passes a LAPSED store row (web win-back is legitimate)", async () => {
    firstResult = { billing_provider: "apple", status: "cancelled" };
    expect(await storeBilledGuard("user-1")).toBeNull();
  });

  it("passes paddle rows regardless of status", async () => {
    firstResult = { billing_provider: "paddle", status: "active" };
    expect(await storeBilledGuard("user-1")).toBeNull();
  });

  it("passes users with no subscription row", async () => {
    firstResult = null;
    expect(await storeBilledGuard("user-1")).toBeNull();
  });
});
