/**
 * Verify the endpoint helpers build the correct paths and forward bodies
 * unchanged. Mocks the api() function so we observe what would be called
 * rather than going through the fetch layer (that's covered separately).
 */

jest.mock("expo-constants", () => ({
  __esModule: true,
  default: { expoConfig: { extra: {
    apiBaseUrl: "https://test", supabaseUrl: "https://x.supabase.co", supabaseAnonKey: "k",
  } } },
}));
jest.mock("react-native-url-polyfill/auto", () => ({}));
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true, default: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() },
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn(),
}));
jest.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { getSession: jest.fn() } }),
}));

const apiMock = jest.fn();
jest.mock("@/api/client", () => ({
  api: (...args: unknown[]) => apiMock(...args),
  ApiError: class extends Error {},
}));

import {
  boot, checkVersion, registerDevice, unregisterDevice,
  listAccounts, listTransactions, updateTransactionCategory,
} from "@/api/endpoints";

beforeEach(() => {
  jest.clearAllMocks();
  apiMock.mockResolvedValue(undefined);
});

describe("endpoint builders", () => {
  it("boot() → GET /api/mobile/boot", async () => {
    await boot();
    expect(apiMock).toHaveBeenCalledWith("/api/mobile/boot");
  });

  it("checkVersion() builds the query string and skips auth", async () => {
    await checkVersion("ios", "1.2.3");
    expect(apiMock).toHaveBeenCalledWith(
      "/api/mobile/version?platform=ios&version=1.2.3",
      { unauthed: true },
    );
  });

  it("checkVersion() omits version when not supplied", async () => {
    await checkVersion("android");
    expect(apiMock).toHaveBeenCalledWith(
      "/api/mobile/version?platform=android",
      { unauthed: true },
    );
  });

  it("registerDevice() POSTs the body as-is", async () => {
    await registerDevice({ platform: "ios", token: "abc", appVersion: "1.0.0" });
    expect(apiMock).toHaveBeenCalledWith(
      "/api/devices/register",
      { method: "POST", body: { platform: "ios", token: "abc", appVersion: "1.0.0" } },
    );
  });

  it("unregisterDevice() POSTs { token }", async () => {
    await unregisterDevice("dead-token");
    expect(apiMock).toHaveBeenCalledWith(
      "/api/devices/unregister",
      { method: "POST", body: { token: "dead-token" } },
    );
  });

  it("listAccounts() → GET /api/accounts", async () => {
    await listAccounts();
    expect(apiMock).toHaveBeenCalledWith("/api/accounts");
  });

  it("listTransactions() with no params hits the bare path", async () => {
    await listTransactions();
    expect(apiMock).toHaveBeenCalledWith("/api/transactions");
  });

  it("listTransactions() forwards all filters, snake_casing the server param names", async () => {
    await listTransactions({
      limit: 25, cursor: "2026-05-20|abc",
      from: "2026-01-01", to: "2026-05-31",
      accountId: "acct-1", categoryId: "cat-1", q: "coffee",
    });
    const [path] = apiMock.mock.calls[0]!;
    expect(path).toContain("limit=25");
    expect(path).toContain("cursor=2026-05-20");  // | gets URL-encoded
    expect(path).toContain("from=2026-01-01");
    expect(path).toContain("to=2026-05-31");
    expect(path).toContain("account_id=acct-1");
    expect(path).toContain("category_id=cat-1");
    expect(path).toContain("q=coffee");
  });

  it("updateTransactionCategory() PATCHes /[id] with the categoryId body", async () => {
    await updateTransactionCategory("tx-1", "cat-1");
    expect(apiMock).toHaveBeenCalledWith(
      "/api/transactions/tx-1",
      { method: "PATCH", body: { categoryId: "cat-1" } },
    );
  });

  it("updateTransactionCategory() accepts null to clear", async () => {
    await updateTransactionCategory("tx-1", null);
    expect(apiMock).toHaveBeenCalledWith(
      "/api/transactions/tx-1",
      { method: "PATCH", body: { categoryId: null } },
    );
  });
});
