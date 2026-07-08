/**
 * api-misc #46 — saveTimezone must accept digit-bearing IANA zones. The old
 * post-slash character class excluded digits, so valid zones like "Etc/GMT+5"
 * / "Etc/GMT-14" silently failed validation and were never persisted (leaving
 * those users on the UTC/default fallback). Arbitrary/injection strings must
 * still be rejected.
 */

import { createMockEnv, mockD1Database } from "../../__mocks__/cfEnvMock";

const mockCore = mockD1Database();
const mockEnv = createMockEnv();
const mockRequireUser = jest.fn();
const mockFlush = jest.fn().mockResolvedValue(undefined);
const mockInvalidate = jest.fn().mockResolvedValue(undefined);

jest.mock("@/app/(app)/_actions/shared", () => ({
  getDbs: () => Promise.resolve({ core: mockCore, env: mockEnv }),
}));
jest.mock("@/lib/auth/request-user", () => ({
  requireRequestUser: () => mockRequireUser(),
}));
jest.mock("@/lib/db/server-session", () => ({
  flushBookmark: (...args: unknown[]) => mockFlush(...args),
}));
jest.mock("@/lib/subscription", () => ({
  invalidateProfileCache: (...args: unknown[]) => mockInvalidate(...args),
}));
jest.mock("@/lib/audit", () => ({ auditAction: jest.fn() }));
jest.mock("@/lib/errors", () => ({ toUserMessage: () => "error" }));
jest.mock("@/lib/mutations", () => ({
  dbGetPaySchedule:    jest.fn(),
  dbUpsertPaySchedule: jest.fn(),
  dbDeletePaySchedule: jest.fn(),
}));
jest.mock("next/cache", () => ({ revalidatePath: jest.fn() }));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

beforeEach(() => {
  jest.clearAllMocks();
  mockRequireUser.mockResolvedValue({ id: USER_A, email: "a@test.com" });
  mockCore._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

import { saveTimezone } from "@/app/(app)/_actions/profile";

function updateIssued(): boolean {
  return (mockCore.prepare as jest.Mock).mock.calls.some(
    ([sql]) => typeof sql === "string" && /UPDATE profiles SET\s+preferred_timezone/.test(sql),
  );
}

describe("saveTimezone — IANA validation", () => {
  it.each(["Etc/GMT+5", "Etc/GMT-14"])(
    "persists digit-bearing zone %s (regression #46)",
    async (tz) => {
      await saveTimezone(tz);
      expect(updateIssued()).toBe(true);
      expect(mockCore._stmt.bind).toHaveBeenCalledWith(tz, USER_A);
    },
  );

  it.each(["America/New_York", "America/Argentina/Buenos_Aires", "UTC"])(
    "persists standard zone %s",
    async (tz) => {
      await saveTimezone(tz);
      expect(updateIssued()).toBe(true);
    },
  );

  it.each(["'; DROP TABLE profiles; --", "not a zone", "", "Foo/Bar Baz"])(
    "rejects invalid input %p without issuing an UPDATE",
    async (tz) => {
      await saveTimezone(tz);
      expect(updateIssued()).toBe(false);
      expect(mockFlush).not.toHaveBeenCalled();
    },
  );
});
