/**
 * Tests for lib/signups.ts — the pre-launch account-creation gate.
 */

import { signupsEnabled } from "@/lib/signups";

describe("signupsEnabled", () => {
  const saved = {
    SIGNUPS_ENABLED: process.env.SIGNUPS_ENABLED,
    ENVIRONMENT:     process.env.ENVIRONMENT,
    NODE_ENV:        process.env.NODE_ENV,
  };

  function setEnv(vars: Partial<Record<"SIGNUPS_ENABLED" | "ENVIRONMENT" | "NODE_ENV", string | undefined>>) {
    for (const [k, v] of Object.entries(vars)) {
      if (v === undefined) delete (process.env as Record<string, string | undefined>)[k];
      else (process.env as Record<string, string | undefined>)[k] = v;
    }
  }

  afterEach(() => {
    setEnv(saved);
  });

  it("is OPEN by default outside production (dev/CI/jest)", () => {
    setEnv({ SIGNUPS_ENABLED: undefined, ENVIRONMENT: "development", NODE_ENV: "development" });
    expect(signupsEnabled()).toBe(true);
  });

  it("is CLOSED by default in production (ENVIRONMENT=production)", () => {
    setEnv({ SIGNUPS_ENABLED: undefined, ENVIRONMENT: "production", NODE_ENV: "production" });
    expect(signupsEnabled()).toBe(false);
  });

  it("keys off ENVIRONMENT, not NODE_ENV (dev worker is an OpenNext prod build)", () => {
    // NODE_ENV=production but ENVIRONMENT=development → the deployed dev worker → OPEN.
    setEnv({ SIGNUPS_ENABLED: undefined, ENVIRONMENT: "development", NODE_ENV: "production" });
    expect(signupsEnabled()).toBe(true);
  });

  it.each(["true", "1", "yes", "TRUE", " Yes "])(
    "honors an explicit truthy SIGNUPS_ENABLED=%s even in production",
    (val) => {
      setEnv({ SIGNUPS_ENABLED: val, ENVIRONMENT: "production", NODE_ENV: "production" });
      expect(signupsEnabled()).toBe(true);
    },
  );

  it.each(["false", "0", "no", "off", ""])(
    "treats SIGNUPS_ENABLED=%s as closed (empty falls through to env default)",
    (val) => {
      setEnv({ SIGNUPS_ENABLED: val, ENVIRONMENT: "production", NODE_ENV: "production" });
      expect(signupsEnabled()).toBe(false);
    },
  );

  it("explicit false closes signups even outside production", () => {
    setEnv({ SIGNUPS_ENABLED: "false", ENVIRONMENT: "development", NODE_ENV: "development" });
    expect(signupsEnabled()).toBe(false);
  });
});
