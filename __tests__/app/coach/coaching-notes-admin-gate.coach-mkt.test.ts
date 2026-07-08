/**
 * Regression (coach-mkt #47): updateCoachingNotes must use the two-signal
 * platform-admin gate (role='admin' AND email==ADMIN_EMAIL) via requireAdmin(),
 * NOT a bare role='admin' read. A role='admin' row whose email does not match
 * ADMIN_EMAIL must be refused and must never reach the coaching_notes UPDATE.
 */

import { createMockEnv, mockD1Database } from "../../../__mocks__/cfEnvMock";

const mockCore = mockD1Database();
const mockEnv = createMockEnv();
const mockRequireUser = jest.fn();
const mockEncrypt = jest.fn(() => "ENC");
const mockFlush = jest.fn().mockResolvedValue(undefined);

jest.mock("@/app/(app)/_actions/shared", () => ({
  getDbs: () => Promise.resolve({ core: mockCore, env: mockEnv }),
}));

jest.mock("@/lib/auth/request-user", () => ({
  requireRequestUser: () => mockRequireUser(),
}));

jest.mock("@/lib/encryption", () => ({
  encryptNote: (...args: unknown[]) => mockEncrypt(...(args as [])),
}));

jest.mock("@/lib/db/server-session", () => ({
  flushBookmark: (...args: unknown[]) => mockFlush(...args),
}));

jest.mock("@/lib/audit", () => ({ auditAction: jest.fn() }));
jest.mock("@/lib/errors", () => ({ toUserMessage: () => "error" }));
jest.mock("@/lib/subscription", () => ({ invalidateProfileCache: jest.fn() }));
jest.mock("@/lib/auth/admin", () => ({ createAdminClient: jest.fn() }));
jest.mock("next/cache", () => ({ revalidatePath: jest.fn() }));

const CLIENT_ID = "11111111-1111-4111-8111-111111111111";
const prevAdminEmail = process.env.ADMIN_EMAIL;

beforeEach(() => {
  jest.clearAllMocks();
  process.env.ADMIN_EMAIL = "admin@test.com";
  mockEncrypt.mockReturnValue("ENC");
  mockFlush.mockResolvedValue(undefined);
  // requireAdmin reads role from core via .first().
  mockCore._stmt.first.mockResolvedValue({ role: "admin" });
});

afterAll(() => {
  process.env.ADMIN_EMAIL = prevAdminEmail;
});

import { updateCoachingNotes } from "@/app/(app)/_actions/coach";

describe("updateCoachingNotes — two-signal admin gate", () => {
  it("writes when caller is the verified platform admin (role + ADMIN_EMAIL)", async () => {
    mockRequireUser.mockResolvedValue({ id: "admin-1", email: "admin@test.com" });
    const res = await updateCoachingNotes(CLIENT_ID, "hello");
    expect(res).toEqual({});
    expect(mockCore._stmt.run).toHaveBeenCalledTimes(1); // the coaching_notes UPDATE
  });

  it("refuses a role='admin' row whose email is NOT ADMIN_EMAIL (no UPDATE)", async () => {
    mockRequireUser.mockResolvedValue({ id: "rogue-admin", email: "rogue@test.com" });
    await expect(updateCoachingNotes(CLIENT_ID, "hello")).rejects.toThrow(/Forbidden/);
    expect(mockCore._stmt.run).not.toHaveBeenCalled();
  });

  it("refuses a non-admin role (no UPDATE)", async () => {
    mockRequireUser.mockResolvedValue({ id: "coach-9", email: "admin@test.com" });
    mockCore._stmt.first.mockResolvedValue({ role: "coach" });
    await expect(updateCoachingNotes(CLIENT_ID, "hello")).rejects.toThrow(/Forbidden/);
    expect(mockCore._stmt.run).not.toHaveBeenCalled();
  });

  it("still validates input before auth (invalid id short-circuits)", async () => {
    mockRequireUser.mockResolvedValue({ id: "admin-1", email: "admin@test.com" });
    const res = await updateCoachingNotes("not-a-uuid", "hello");
    expect(res).toEqual({ error: "Invalid id" });
    expect(mockCore._stmt.run).not.toHaveBeenCalled();
  });
});
