/**
 * api() — bearer token injection, error normalisation, abort wiring.
 */

import { api, ApiError } from "@/api/client";

// Mock expo-constants so the supabase module loads (its top-level
// validation throws otherwise).
jest.mock("expo-constants", () => ({
  __esModule: true,
  default: {
    expoConfig: {
      extra: {
        apiBaseUrl:      "https://makeitcompound.test",
        supabaseUrl:     "https://test.supabase.co",
        supabaseAnonKey: "test-anon",
      },
    },
  },
}));

jest.mock("react-native-url-polyfill/auto", () => ({}));
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() },
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync:   jest.fn(),
  setItemAsync:   jest.fn(),
  deleteItemAsync: jest.fn(),
}));

const mockGetSession = jest.fn();
const mockRefreshSession = jest.fn();
// Wrap each method in an arrow so the const lookup is deferred until the
// API methods are actually called from a test (vs at module-load time,
// when the consts are still in TDZ because jest.mock is hoisted above).
jest.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      getSession:     (...args: unknown[]) => mockGetSession(...args),
      refreshSession: (...args: unknown[]) => mockRefreshSession(...args),
    },
  }),
}));

const ORIGINAL_FETCH = global.fetch;
let fetchMock: jest.Mock;

beforeEach(() => {
  fetchMock = jest.fn();
  global.fetch = fetchMock as unknown as typeof fetch;
  mockGetSession.mockResolvedValue({ data: { session: { access_token: "user-jwt" } } });
});

afterAll(() => { global.fetch = ORIGINAL_FETCH; });

describe("api()", () => {
  it("adds Authorization: Bearer <token> from the current Supabase session", async () => {
    fetchMock.mockResolvedValue({ ok: true, text: async () => '{"x":1}' });
    await api("/api/accounts");
    const opts = fetchMock.mock.calls[0]![1] as { headers: Record<string, string> };
    expect(opts.headers.Authorization).toBe("Bearer user-jwt");
    expect(opts.headers.Accept).toBe("application/json");
  });

  it("throws ApiError with status 401 when no session is available", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null } });
    await expect(api("/api/accounts")).rejects.toThrow(ApiError);
    await expect(api("/api/accounts")).rejects.toMatchObject({ status: 401, code: "no_session" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("skips Authorization when unauthed:true is passed (version gate)", async () => {
    fetchMock.mockResolvedValue({ ok: true, text: async () => "{}" });
    await api("/api/mobile/version?platform=ios", { unauthed: true });
    const opts = fetchMock.mock.calls[0]![1] as { headers: Record<string, string> };
    expect(opts.headers.Authorization).toBeUndefined();
  });

  it("sends a JSON body + Content-Type when body is provided", async () => {
    fetchMock.mockResolvedValue({ ok: true, text: async () => "{}" });
    await api("/api/devices/register", {
      method: "POST",
      body:   { platform: "ios", token: "abc" },
    });
    const opts = fetchMock.mock.calls[0]![1] as { headers: Record<string, string>; body: string; method: string };
    expect(opts.method).toBe("POST");
    expect(opts.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(opts.body)).toEqual({ platform: "ios", token: "abc" });
  });

  it("returns parsed JSON on 2xx", async () => {
    fetchMock.mockResolvedValue({ ok: true, text: async () => '{"accounts":[]}' });
    const out = await api<{ accounts: unknown[] }>("/api/accounts");
    expect(out.accounts).toEqual([]);
  });

  it("returns undefined for empty 2xx bodies (204 etc.)", async () => {
    fetchMock.mockResolvedValue({ ok: true, text: async () => "" });
    const out = await api("/api/devices/unregister", { method: "POST", body: { token: "x" } });
    expect(out).toBeUndefined();
  });

  it("throws ApiError shaped from the server's { error, code, issues } body", async () => {
    fetchMock.mockResolvedValue({
      ok: false, status: 400,
      json: async () => ({ error: "Invalid body", code: "same_category", issues: { foo: 1 } }),
    });
    try {
      await api("/api/budget/cover", { method: "POST", body: {} });
      fail("expected ApiError");
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      const err = e as ApiError;
      expect(err.status).toBe(400);
      expect(err.code).toBe("same_category");
      expect(err.message).toBe("Invalid body");
      expect(err.issues).toEqual({ foo: 1 });
    }
  });

  it("falls back to a generic message when error body is non-JSON", async () => {
    fetchMock.mockResolvedValue({
      ok: false, status: 502,
      json: async () => { throw new Error("not json"); },
    });
    await expect(api("/api/accounts")).rejects.toMatchObject({
      status: 502,
      message: "Request failed (502)",
    });
  });

  it("prepends apiBaseUrl when path is relative, leaves absolute URLs alone", async () => {
    fetchMock.mockResolvedValue({ ok: true, text: async () => "{}" });
    await api("/api/accounts");
    expect(fetchMock.mock.calls[0]![0]).toBe("https://makeitcompound.test/api/accounts");

    fetchMock.mockClear();
    await api("https://other.example.com/whatever");
    expect(fetchMock.mock.calls[0]![0]).toBe("https://other.example.com/whatever");
  });
});
