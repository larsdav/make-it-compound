/**
 * Tests for lib/auth/require-admin.ts — the shared /api/admin/* gate.
 *
 * Security contract (SEC-4): a platform admin must satisfy BOTH the configured
 * ADMIN_EMAIL (case-insensitive) AND profiles.role='admin'. Either signal
 * failing — or ADMIN_EMAIL being unset — must close the route (fail CLOSED).
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";
import { isPlatformAdmin, isPlatformAdminById } from "@/lib/auth/require-admin";
import type { CompoundEnv } from "@/lib/db/env";

const env = createMockEnv();
const cenv = env as unknown as CompoundEnv;
const ADMIN = "admin@test.com";

let roleRow: { role: string } | null = null;
const ORIGINAL_ADMIN_EMAIL = process.env.ADMIN_EMAIL;

beforeEach(() => {
  jest.clearAllMocks();
  roleRow = null;
  process.env.ADMIN_EMAIL = ADMIN;
  env.DB_CORE._stmt.first.mockImplementation(async () => roleRow);
});

afterAll(() => {
  process.env.ADMIN_EMAIL = ORIGINAL_ADMIN_EMAIL;
});

describe("isPlatformAdmin", () => {
  it("allows the configured admin email with role='admin'", async () => {
    roleRow = { role: "admin" };
    expect(await isPlatformAdmin({ id: "u1", email: ADMIN }, cenv)).toBe(true);
  });

  it("matches the email case-insensitively", async () => {
    roleRow = { role: "admin" };
    expect(await isPlatformAdmin({ id: "u1", email: "ADMIN@TEST.COM" }, cenv)).toBe(true);
  });

  it("denies a matching email when the D1 role is not admin", async () => {
    roleRow = { role: "user" };
    expect(await isPlatformAdmin({ id: "u1", email: ADMIN }, cenv)).toBe(false);
  });

  it("denies a non-admin email even if their role were admin", async () => {
    roleRow = { role: "admin" };
    expect(await isPlatformAdmin({ id: "u1", email: "someone@else.com" }, cenv)).toBe(false);
  });

  it("fails CLOSED when ADMIN_EMAIL is unset", async () => {
    delete process.env.ADMIN_EMAIL;
    roleRow = { role: "admin" };
    expect(await isPlatformAdmin({ id: "u1", email: ADMIN }, cenv)).toBe(false);
  });

  it("denies when the profile row is missing", async () => {
    roleRow = null;
    expect(await isPlatformAdmin({ id: "u1", email: ADMIN }, cenv)).toBe(false);
  });
});

describe("isPlatformAdminById", () => {
  it("allows the configured admin id whose profile row matches both signals", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({ role: "admin", email: ADMIN });
    expect(await isPlatformAdminById("u1", env as never)).toBe(true);
  });

  it("denies when the D1 role is not admin (called with no callerEmail — original behavior)", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({ role: "user", email: ADMIN });
    expect(await isPlatformAdminById("u1", env as never)).toBe(false);
  });

  it("fails CLOSED when ADMIN_EMAIL is unset, even with a matching callerEmail", async () => {
    delete process.env.ADMIN_EMAIL;
    expect(await isPlatformAdminById("u1", env as never, ADMIN)).toBe(false);
    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
  });

  // ── callerEmail fast path (2026-07-10) ────────────────────────────────────
  describe("callerEmail fast path", () => {
    it("returns false with ZERO D1 reads when callerEmail doesn't match ADMIN_EMAIL", async () => {
      expect(await isPlatformAdminById("u1", env as never, "someone@else.com")).toBe(false);
      expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
    });

    it("matches case-insensitively before skipping D1", async () => {
      expect(await isPlatformAdminById("u1", env as never, "SOMEONE@ELSE.COM")).toBe(false);
      expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
    });

    it("a MATCHING callerEmail still runs the full two-signal D1 check (never email-only)", async () => {
      // Email matches, but the D1 role does not — must still deny. Proves the
      // fast path is a short-circuit-to-false only, never a short-circuit-to-true.
      env.DB_CORE._stmt.first.mockResolvedValue({ role: "user", email: ADMIN });
      expect(await isPlatformAdminById("u1", env as never, ADMIN)).toBe(false);
      expect(env.DB_CORE.prepare).toHaveBeenCalled();
    });

    it("a matching callerEmail + role='admin' + matching D1 email → true", async () => {
      env.DB_CORE._stmt.first.mockResolvedValue({ role: "admin", email: ADMIN });
      expect(await isPlatformAdminById("u1", env as never, ADMIN)).toBe(true);
    });

    it("omitting callerEmail entirely preserves the original always-hits-D1 behavior", async () => {
      env.DB_CORE._stmt.first.mockResolvedValue({ role: "admin", email: ADMIN });
      expect(await isPlatformAdminById("u1", env as never)).toBe(true);
      expect(env.DB_CORE.prepare).toHaveBeenCalledTimes(1);
    });

    it("treats callerEmail=null as a known non-match — zero D1 reads", async () => {
      expect(await isPlatformAdminById("u1", env as never, null)).toBe(false);
      expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
    });
  });
});
