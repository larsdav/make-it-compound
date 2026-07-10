/**
 * Tests for app/(app)/_actions/home-value.ts's cost-bearing flows.
 *
 * Audit-verified bug (2026-07-10): the "Add a Home" flow called the AVM
 * provider TWICE per home — `previewHomeValue` estimates the address, then
 * seconds later `addHomeWithValue` (or `linkHomeValue`, the "Change address"
 * path) independently estimates the SAME address again. Each RentCast call is
 * billed and the free tier is only 50/mo. These tests exercise the REAL
 * provider + REAL estimateByAddressCached cache against a mocked
 * global.fetch, so a regression that reintroduces the double call shows up as
 * an extra fetch — mirrors the mocking style of __tests__/api-misc/save-timezone.test.ts.
 */

import { createMockEnv, mockD1Database } from "../../../../__mocks__/cfEnvMock";

const mockCore = mockD1Database();
const mockEnv = createMockEnv();
const mockRequireUser = jest.fn();

jest.mock("@/app/(app)/_actions/shared", () => ({
  getDbs: () => Promise.resolve({ core: mockCore, env: mockEnv }),
}));
jest.mock("@/lib/cf-context", () => ({
  getEnvAsync: () => Promise.resolve(mockEnv),
}));
jest.mock("@/lib/auth/request-user", () => ({
  requireRequestUser: () => mockRequireUser(),
}));
jest.mock("@/lib/billing/tier", () => ({
  isPlusTier: jest.fn().mockResolvedValue(true),
}));
jest.mock("@/lib/db/server-session", () => ({
  flushBookmark: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("@/lib/accounts-cache", () => ({
  invalidateAccountsForUser: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("@/lib/audit", () => ({ auditAction: jest.fn() }));
jest.mock("@/lib/anomaly", () => ({ detectUnauthorizedAccess: jest.fn() }));
jest.mock("@/lib/errors", () => ({ toUserMessage: () => "error" }));
jest.mock("next/cache", () => ({ revalidatePath: jest.fn() }));

const ACCOUNT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01";

jest.mock("@/lib/mutations", () => ({
  dbCreateAccount: jest.fn().mockResolvedValue("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01"),
  dbGetHomeValueLink: jest.fn().mockResolvedValue({
    accountId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01",
    provider: null,
    providerRef: null,
    autoSync: false,
    isManualOverride: false,
    lastSyncedAt: null,
    currentBalanceCents: 0,
  }),
  dbGetHomeValueAddress: jest.fn(),
  dbLinkHomeValue: jest.fn().mockResolvedValue(1),
  dbApplyHomeValueRefresh: jest.fn(),
  dbSetHomeValueAutoSync: jest.fn(),
  dbSetHomeValueManualOverride: jest.fn(),
  dbDetachHomeValue: jest.fn(),
}));

const USER = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email: "a@test.com" };
const ADDR = { line1: "123 Main St", city: "Austin", state: "TX", postalCode: "78701" };

function jsonRes(data: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data, text: async () => JSON.stringify(data) } as unknown as Response;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRequireUser.mockResolvedValue(USER);
  process.env.HOME_VALUE_ENABLED = "true";
  process.env.RENTCAST_API_KEY = "rc_test_key";
  delete process.env.HOME_VALUE_PROVIDER;

  // Fresh in-memory KV per test so cache state doesn't leak across cases —
  // this is what makes the preview→commit cache hit actually observable.
  const store = new Map<string, string>();
  (mockEnv.KV_CACHE.get as jest.Mock).mockImplementation(async (k: string) => store.get(k) ?? null);
  (mockEnv.KV_CACHE.put as jest.Mock).mockImplementation(async (k: string, v: string) => { store.set(k, v); });
});

afterEach(() => {
  delete process.env.HOME_VALUE_ENABLED;
  delete process.env.RENTCAST_API_KEY;
});

describe("preview → add/link cost de-dupe (2026-07-10 audit)", () => {
  it("previewHomeValue then addHomeWithValue costs exactly ONE provider call", async () => {
    const fetchSpy = jest.fn(async () => jsonRes({ price: 500000, id: "prop_1" }));
    global.fetch = fetchSpy as unknown as typeof fetch;

    const { previewHomeValue, addHomeWithValue } = await import("@/app/(app)/_actions/home-value");

    const preview = await previewHomeValue(ADDR);
    expect(preview).toMatchObject({ estimate: { valueCents: 50_000_000 } });

    const added = await addHomeWithValue({ name: "Home", ...ADDR });
    expect(added).toMatchObject({ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01" });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("previewHomeValue then linkHomeValue (the 'Change address' path) costs exactly ONE provider call", async () => {
    const fetchSpy = jest.fn(async () => jsonRes({ price: 500000, id: "prop_1" }));
    global.fetch = fetchSpy as unknown as typeof fetch;

    const { previewHomeValue, linkHomeValue } = await import("@/app/(app)/_actions/home-value");

    await previewHomeValue(ADDR);
    const linked = await linkHomeValue(ACCOUNT_ID, ADDR);
    expect(linked).not.toHaveProperty("error");

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("a provider error during preview is never cached — the next preview retries live", async () => {
    const fetchSpy = jest.fn(async () => jsonRes({}, 429));
    global.fetch = fetchSpy as unknown as typeof fetch;

    const { previewHomeValue } = await import("@/app/(app)/_actions/home-value");

    const first = await previewHomeValue(ADDR);
    expect(first).toHaveProperty("error");
    const second = await previewHomeValue(ADDR);
    expect(second).toHaveProperty("error");

    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
