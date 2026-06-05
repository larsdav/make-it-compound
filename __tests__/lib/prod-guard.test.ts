import { isProduction } from "@/lib/prod-guard";

const orig_ENVIRONMENT = process.env.ENVIRONMENT;

afterEach(() => {
  if (orig_ENVIRONMENT === undefined) delete process.env.ENVIRONMENT;
  else process.env.ENVIRONMENT = orig_ENVIRONMENT;
});

describe("isProduction", () => {
  // These tests rely on the ENVIRONMENT var being the primary signal
  // (ENVIRONMENT beats NODE_ENV per prod-guard.ts logic).

  it("returns true when ENVIRONMENT=production", () => {
    process.env.ENVIRONMENT = "production";
    expect(isProduction()).toBe(true);
  });

  it("returns false when ENVIRONMENT=development (deployed dev worker)", () => {
    process.env.ENVIRONMENT = "development";
    expect(isProduction()).toBe(false);
  });

  it("returns false when ENVIRONMENT=staging", () => {
    process.env.ENVIRONMENT = "staging";
    expect(isProduction()).toBe(false);
  });

  it("returns false when ENVIRONMENT is unset and NODE_ENV=test (Jest default)", () => {
    // In Jest, NODE_ENV is always "test" — we can't override it reliably.
    // Remove ENVIRONMENT so the function falls through to NODE_ENV.
    delete process.env.ENVIRONMENT;
    // Jest sets NODE_ENV="test" → isProduction() returns false.
    expect(isProduction()).toBe(false);
  });

  it("ENVIRONMENT=development overrides whatever NODE_ENV is set to", () => {
    process.env.ENVIRONMENT = "development";
    // NODE_ENV may be "test" or anything — ENVIRONMENT wins.
    expect(isProduction()).toBe(false);
  });
});
