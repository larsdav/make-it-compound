/**
 * Tests for schemas/env.ts — the environment variable validator.
 */

import { safeParseEnv, parseEnv } from "@/schemas/env";

const VALID_ENV = {
  NEXT_PUBLIC_SUPABASE_URL:      "https://example.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9XXX",
  SUPABASE_SERVICE_ROLE_KEY:     "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9YYY",
  DATA_ENCRYPTION_KEY:           "a".repeat(64),
  RESEND_API_KEY:                "re_xxxxxxxxxxxxx",
};

describe("safeParseEnv", () => {
  it("returns ok=true when all required vars are present and valid", () => {
    const r = safeParseEnv(VALID_ENV);
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
    expect(r.data).not.toBeNull();
  });

  it("reports missing required vars", () => {
    const r = safeParseEnv({ ...VALID_ENV, DATA_ENCRYPTION_KEY: undefined });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.variable === "DATA_ENCRYPTION_KEY")).toBe(true);
  });

  it("rejects DATA_ENCRYPTION_KEY that is not 64 hex chars", () => {
    const r = safeParseEnv({ ...VALID_ENV, DATA_ENCRYPTION_KEY: "short" });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.variable === "DATA_ENCRYPTION_KEY")).toBe(true);
  });

  it("rejects DATA_ENCRYPTION_KEY with non-hex characters", () => {
    const r = safeParseEnv({ ...VALID_ENV, DATA_ENCRYPTION_KEY: "z".repeat(64) });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.variable === "DATA_ENCRYPTION_KEY")).toBe(true);
  });

  it("rejects an invalid Supabase URL", () => {
    const r = safeParseEnv({ ...VALID_ENV, NEXT_PUBLIC_SUPABASE_URL: "not a url" });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.variable === "NEXT_PUBLIC_SUPABASE_URL")).toBe(true);
  });

  it("warns when only one half of the Plaid pair is set", () => {
    const r = safeParseEnv({ ...VALID_ENV, PLAID_CLIENT_ID: "c-1234567890" });
    expect(r.ok).toBe(true);
    expect(r.warnings.some((w) => w.includes("PLAID_SECRET missing"))).toBe(true);
  });

  it("warns when both Plaid vars are absent (banking disabled)", () => {
    const r = safeParseEnv(VALID_ENV);
    expect(r.warnings.some((w) => w.includes("Plaid not configured"))).toBe(true);
  });

  it("warns when production NODE_ENV pairs with non-production PLAID_ENV", () => {
    const r = safeParseEnv({
      ...VALID_ENV,
      NODE_ENV:          "production",
      PLAID_CLIENT_ID:   "c-1234567890",
      PLAID_SECRET:      "s-1234567890",
      PLAID_ENV:         "sandbox",
    });
    expect(r.warnings.some((w) => w.includes("NODE_ENV is production"))).toBe(true);
  });

  it("requires TURNSTILE_SECRET_KEY in production (login fails closed without it)", () => {
    const r = safeParseEnv({ ...VALID_ENV, NODE_ENV: "production" });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.variable === "TURNSTILE_SECRET_KEY")).toBe(true);
  });

  it("accepts a production env once TURNSTILE_SECRET_KEY is present", () => {
    const r = safeParseEnv({
      ...VALID_ENV,
      NODE_ENV:             "production",
      TURNSTILE_SECRET_KEY: "0x4AAAAAAA_secret",
    });
    expect(r.errors.some((e) => e.variable === "TURNSTILE_SECRET_KEY")).toBe(false);
  });

  it("does not require TURNSTILE_SECRET_KEY outside production", () => {
    const r = safeParseEnv({ ...VALID_ENV, NODE_ENV: "development" });
    expect(r.errors.some((e) => e.variable === "TURNSTILE_SECRET_KEY")).toBe(false);
  });

  // The deployed DEV worker is an OpenNext production build (NODE_ENV="production")
  // but sets ENVIRONMENT="development" and intentionally omits Turnstile. ENVIRONMENT
  // must win over NODE_ENV here, or the whole dev worker 500s on boot (2026-06-03).
  it("does not require TURNSTILE_SECRET_KEY when ENVIRONMENT=development despite NODE_ENV=production", () => {
    const r = safeParseEnv({ ...VALID_ENV, NODE_ENV: "production", ENVIRONMENT: "development" });
    expect(r.errors.some((e) => e.variable === "TURNSTILE_SECRET_KEY")).toBe(false);
  });

  it("requires TURNSTILE_SECRET_KEY when ENVIRONMENT=production", () => {
    const r = safeParseEnv({ ...VALID_ENV, NODE_ENV: "production", ENVIRONMENT: "production" });
    expect(r.errors.some((e) => e.variable === "TURNSTILE_SECRET_KEY")).toBe(true);
  });

  // Dev sets NEXT_PUBLIC_TURNSTILE_SITE_KEY="" (disabled) as a wrangler var, and
  // the OpenNext runtime may surface it as null. A bare .optional() rejects both,
  // crashing the worker on boot (2026-06-03 dev 500). Empty/null must be tolerated.
  it.each([["empty string", ""], ["null", null]])(
    "tolerates NEXT_PUBLIC_TURNSTILE_SITE_KEY = %s (treats as disabled)",
    (_label, value) => {
      const r = safeParseEnv({ ...VALID_ENV, NEXT_PUBLIC_TURNSTILE_SITE_KEY: value as unknown as string });
      expect(r.errors.some((e) => e.variable === "NEXT_PUBLIC_TURNSTILE_SITE_KEY")).toBe(false);
    },
  );

  // Paddle is the sole billing provider (default), and every PADDLE_* var is
  // .optional() — without a prod guard a worker missing them boots fine and
  // only fails at the first checkout/webhook. The requirement is gated on
  // signups being OPEN (you can't take payments before signups), so the pre-launch
  // prod deploy — signups CLOSED, Paddle not yet configured — must still validate.
  const PROD_SIGNUPS_OPEN_ENV = {
    ...VALID_ENV,
    ENVIRONMENT:            "production",
    TURNSTILE_SECRET_KEY:   "0x4AAAAAAA_secret",
    SESSION_TIMEOUT_SECRET: "s".repeat(32),
    HEALTH_CHECK_SECRET:    "h".repeat(32),
    ADMIN_EMAIL:            "admin@makeitcompound.com",
    SIGNUPS_ENABLED:        "true",
  };

  it("requires the core Paddle vars when opening signups in production on Paddle", () => {
    const r = safeParseEnv(PROD_SIGNUPS_OPEN_ENV);
    expect(r.ok).toBe(false);
    for (const v of ["PADDLE_API_KEY", "PADDLE_WEBHOOK_SECRET", "PADDLE_MONTHLY_PRICE_ID", "PADDLE_ANNUAL_PRICE_ID"]) {
      expect(r.errors.some((e) => e.variable === v)).toBe(true);
    }
  });

  it("accepts open signups in production once the core Paddle vars are present", () => {
    const r = safeParseEnv({
      ...PROD_SIGNUPS_OPEN_ENV,
      PADDLE_API_KEY:          "pdl_live_xxx",
      PADDLE_WEBHOOK_SECRET:   "pdl_ntfset_xxx",
      PADDLE_MONTHLY_PRICE_ID: "pri_monthly",
      PADDLE_ANNUAL_PRICE_ID:  "pri_annual",
    });
    expect(r.ok).toBe(true);
  });

  it("does NOT require Paddle vars in production while signups are closed (pre-launch)", () => {
    // The pre-launch state: ENVIRONMENT=production, signups closed by default,
    // Paddle not yet configured. Must validate so the gated deploy can ship.
    const r = safeParseEnv({
      ...VALID_ENV,
      ENVIRONMENT:            "production",
      TURNSTILE_SECRET_KEY:   "0x4AAAAAAA_secret",
      SESSION_TIMEOUT_SECRET: "s".repeat(32),
      HEALTH_CHECK_SECRET:    "h".repeat(32),
      ADMIN_EMAIL:            "admin@makeitcompound.com",
    });
    expect(r.ok).toBe(true);
    expect(r.errors.some((e) => e.variable.startsWith("PADDLE_"))).toBe(false);
  });

  // LIFE-4 (2026-07-01 audit): the /admin gates (middleware + layout + API)
  // now FAIL CLOSED on the email half, so an unset ADMIN_EMAIL silently locks
  // the platform admin out. Required in prod, NOT gated on signups (the admin
  // account exists pre-launch) — mirrors SESSION_TIMEOUT_SECRET.
  it("requires ADMIN_EMAIL in production even while signups are closed", () => {
    const r = safeParseEnv({
      ...VALID_ENV,
      ENVIRONMENT:            "production",
      TURNSTILE_SECRET_KEY:   "0x4AAAAAAA_secret",
      SESSION_TIMEOUT_SECRET: "s".repeat(32),
      HEALTH_CHECK_SECRET:    "h".repeat(32),
    });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.variable === "ADMIN_EMAIL")).toBe(true);
  });

  // OPS-3 (2026-06-29): without HEALTH_CHECK_SECRET, /api/health 404s to every
  // caller (tokenMatches() fails closed), silently breaking uptime monitoring.
  // Required in prod, NOT gated on signups (protects admin/coach path monitoring
  // pre-launch) — mirrors SESSION_TIMEOUT_SECRET.
  it("requires HEALTH_CHECK_SECRET in production even while signups are closed", () => {
    const r = safeParseEnv({
      ...VALID_ENV,
      ENVIRONMENT:            "production",
      TURNSTILE_SECRET_KEY:   "0x4AAAAAAA_secret",
      SESSION_TIMEOUT_SECRET: "s".repeat(32),
    });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.variable === "HEALTH_CHECK_SECRET")).toBe(true);
  });

  it("does not require HEALTH_CHECK_SECRET outside production", () => {
    const r = safeParseEnv({ ...VALID_ENV, ENVIRONMENT: "development" });
    expect(r.errors.some((e) => e.variable === "HEALTH_CHECK_SECRET")).toBe(false);
  });

  // Security review 2026-06-25: the idle/absolute session cap (lib/session-timeout.ts)
  // and the step-up MFA gate on destructive actions (lib/mfa/step-up.ts, which
  // falls back to SESSION_TIMEOUT_SECRET) both FAIL OPEN when the secret is
  // absent. Production must fail at deploy/health, not silently ship with both
  // gates disabled — even pre-launch (these protect existing admin/coach sessions).
  it("requires SESSION_TIMEOUT_SECRET in production (session cap + step-up MFA fail open without it)", () => {
    const r = safeParseEnv({
      ...VALID_ENV,
      ENVIRONMENT:          "production",
      TURNSTILE_SECRET_KEY: "0x4AAAAAAA_secret",
    });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.variable === "SESSION_TIMEOUT_SECRET")).toBe(true);
  });

  it("requires SESSION_TIMEOUT_SECRET in production even while signups are closed (pre-launch)", () => {
    // Distinct from Paddle/Turnstile: this guard is NOT gated on signups being
    // open, because logged-in admin/coach sessions exist before public launch.
    const r = safeParseEnv({
      ...VALID_ENV,
      ENVIRONMENT:          "production",
      TURNSTILE_SECRET_KEY: "0x4AAAAAAA_secret",
      SIGNUPS_ENABLED:      "false",
    });
    expect(r.errors.some((e) => e.variable === "SESSION_TIMEOUT_SECRET")).toBe(true);
  });

  it("accepts a production env once SESSION_TIMEOUT_SECRET is present", () => {
    const r = safeParseEnv({
      ...VALID_ENV,
      ENVIRONMENT:            "production",
      TURNSTILE_SECRET_KEY:   "0x4AAAAAAA_secret",
      SESSION_TIMEOUT_SECRET: "s".repeat(32),
    });
    expect(r.errors.some((e) => e.variable === "SESSION_TIMEOUT_SECRET")).toBe(false);
  });

  it("does not require SESSION_TIMEOUT_SECRET outside production", () => {
    const r = safeParseEnv({ ...VALID_ENV, ENVIRONMENT: "development" });
    expect(r.errors.some((e) => e.variable === "SESSION_TIMEOUT_SECRET")).toBe(false);
  });

  it("rejects a too-short SESSION_TIMEOUT_SECRET", () => {
    const r = safeParseEnv({ ...VALID_ENV, SESSION_TIMEOUT_SECRET: "short" });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.variable === "SESSION_TIMEOUT_SECRET")).toBe(true);
  });

  it("does not require Paddle vars outside production", () => {
    const r = safeParseEnv({ ...VALID_ENV, ENVIRONMENT: "development", SIGNUPS_ENABLED: "true" });
    expect(r.errors.some((e) => e.variable.startsWith("PADDLE_"))).toBe(false);
  });

  it("does not require Paddle vars when BILLING_PROVIDER is not paddle", () => {
    // A stale "stripe" value is rejected at runtime by getBillingProvider(), not
    // by env validation — so the env guard must not double-fail on Paddle vars.
    const r = safeParseEnv({ ...PROD_SIGNUPS_OPEN_ENV, BILLING_PROVIDER: "stripe" });
    expect(r.errors.some((e) => e.variable.startsWith("PADDLE_"))).toBe(false);
  });

  it("rejects non-numeric resilience overrides", () => {
    const r = safeParseEnv({ ...VALID_ENV, PLAID_RETRY_MAX: "not-a-number" });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.variable === "PLAID_RETRY_MAX")).toBe(true);
  });

  it("accepts valid numeric resilience overrides", () => {
    const r = safeParseEnv({
      ...VALID_ENV,
      PLAID_RETRY_MAX:          "5",
      PLAID_REQUEST_TIMEOUT_MS: "15000",
    });
    expect(r.ok).toBe(true);
  });
});

describe("parseEnv (throwing)", () => {
  it("returns the parsed data on success", () => {
    const env = parseEnv(VALID_ENV);
    expect(env.NEXT_PUBLIC_SUPABASE_URL).toBe("https://example.supabase.co");
  });

  it("throws on failure with a readable summary", () => {
    expect(() => parseEnv({})).toThrow(/Environment validation failed/);
    expect(() => parseEnv({})).toThrow(/NEXT_PUBLIC_SUPABASE_URL/);
  });
});
