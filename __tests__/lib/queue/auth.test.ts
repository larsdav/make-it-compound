/**
 * Tests for lib/queue/auth.ts — bearer-token cron auth.
 */

import { verifyJobsTrigger } from "@/lib/queue/auth";

const SECRET = "x".repeat(40);

const originalEnv = process.env;

beforeEach(() => {
  process.env = { ...originalEnv };
});

afterAll(() => {
  process.env = originalEnv;
});

describe("verifyJobsTrigger", () => {
  it("refuses when the secret env var is not configured", () => {
    delete process.env.JOBS_TRIGGER_SECRET;
    const r = verifyJobsTrigger(`Bearer ${SECRET}`);
    expect(r.authorized).toBe(false);
    expect(r.reason).toBe("secret_not_configured");
  });

  it("refuses when the Authorization header is missing", () => {
    process.env.JOBS_TRIGGER_SECRET = SECRET;
    const r = verifyJobsTrigger(null);
    expect(r.authorized).toBe(false);
    expect(r.reason).toBe("missing_authorization_header");
  });

  it("refuses non-Bearer schemes", () => {
    process.env.JOBS_TRIGGER_SECRET = SECRET;
    const r = verifyJobsTrigger(`Basic ${SECRET}`);
    expect(r.authorized).toBe(false);
    expect(r.reason).toBe("bad_scheme");
  });

  it("refuses when the secret length differs", () => {
    process.env.JOBS_TRIGGER_SECRET = SECRET;
    const r = verifyJobsTrigger(`Bearer ${"x".repeat(10)}`);
    expect(r.authorized).toBe(false);
    expect(r.reason).toBe("bad_secret");
  });

  it("refuses when the secret content differs", () => {
    process.env.JOBS_TRIGGER_SECRET = SECRET;
    const r = verifyJobsTrigger(`Bearer ${"y".repeat(40)}`);
    expect(r.authorized).toBe(false);
    expect(r.reason).toBe("bad_secret");
  });

  it("authorizes a matching bearer token", () => {
    process.env.JOBS_TRIGGER_SECRET = SECRET;
    const r = verifyJobsTrigger(`Bearer ${SECRET}`);
    expect(r.authorized).toBe(true);
  });
});
