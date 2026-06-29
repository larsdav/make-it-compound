/**
 * Tests for lib/auth/require-admin.ts — the shared /api/admin/* gate.
 *
 * Security contract (SEC-4): a platform admin must satisfy BOTH the configured
 * ADMIN_EMAIL (case-insensitive) AND profiles.role='admin'. Either signal
 * failing — or ADMIN_EMAIL being unset — must close the route (fail CLOSED).
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";
import { isPlatformAdmin } from "@/lib/auth/require-admin";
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
