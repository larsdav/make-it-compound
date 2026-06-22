/**
 * Regression: the Supabase session storage adapter must round-trip values
 * LARGER than expo-secure-store's ~2048-byte per-value limit. A real session
 * (two ES256 JWTs + the user object incl. MFA `factors`) runs ~2.5–3 KB; the
 * old single-key adapter silently lost the oversized write on Android, so the
 * session never persisted and the user re-entered their email on every cold
 * start. The adapter now chunks across `<key>.<n>` keys.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// In-memory SecureStore that ENFORCES the 2048-byte limit (the production
// failure mode) so a test would catch any regression to single-key storage.
const store = new Map<string, string>();
const LIMIT = 2048;

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async (key: string) => (store.has(key) ? store.get(key)! : null)),
  setItemAsync: vi.fn(async (key: string, value: string) => {
    if (Buffer.byteLength(value, "utf8") > LIMIT) {
      throw new Error("SecureStore value too large");
    }
    store.set(key, value);
  }),
  deleteItemAsync: vi.fn(async (key: string) => {
    store.delete(key);
  }),
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  AppState: { addEventListener: vi.fn() },
}));

// The module reads these at import time and throws without them.
process.env.EXPO_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ auth: {} }) }));

// Dynamic import: a static import is hoisted above the env assignments above,
// so the module would throw on missing env. Import after env is set.
let ExpoSecureStoreAdapter: typeof import("../../lib/supabase").ExpoSecureStoreAdapter;
beforeAll(async () => {
  ({ ExpoSecureStoreAdapter } = await import("../../lib/supabase"));
});

beforeEach(() => store.clear());

describe("ExpoSecureStoreAdapter (chunked SecureStore)", () => {
  it("round-trips a value larger than the 2048-byte limit", async () => {
    const big = "x".repeat(6000); // ~6 KB, well over the limit
    await ExpoSecureStoreAdapter.setItem("sb-ref-auth-token", big);
    expect(await ExpoSecureStoreAdapter.getItem("sb-ref-auth-token")).toBe(big);
  });

  it("round-trips a small value verbatim (no chunk head)", async () => {
    await ExpoSecureStoreAdapter.setItem("k", "small");
    expect(store.get("k")).toBe("small"); // stored as-is, not "chunked:1"
    expect(await ExpoSecureStoreAdapter.getItem("k")).toBe("small");
  });

  it("returns null for an absent key", async () => {
    expect(await ExpoSecureStoreAdapter.getItem("missing")).toBeNull();
  });

  it("removeItem clears every chunk (no stale tail)", async () => {
    await ExpoSecureStoreAdapter.setItem("k", "y".repeat(6000));
    await ExpoSecureStoreAdapter.removeItem("k");
    expect(store.size).toBe(0);
    expect(await ExpoSecureStoreAdapter.getItem("k")).toBeNull();
  });

  it("overwriting a long value with a shorter one leaves no corrupting tail", async () => {
    await ExpoSecureStoreAdapter.setItem("k", "a".repeat(6000));
    await ExpoSecureStoreAdapter.setItem("k", "b".repeat(2000));
    expect(await ExpoSecureStoreAdapter.getItem("k")).toBe("b".repeat(2000));
  });
});
