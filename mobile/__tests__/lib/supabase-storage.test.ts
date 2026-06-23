/**
 * The Supabase session storage adapter must persist sessions reliably on
 * Android, where two failure modes log the user out:
 *
 *   1. SIZE. expo-secure-store's ~2048-byte soft limit dropped oversized
 *      single-key writes — a real session (two ES256 JWTs + the user object
 *      incl. MFA `factors`) can exceed it. The adapter chunks across
 *      `<key>.<gen>.<i>` keys when needed, but keeps a typical sub-2 KB session
 *      to a SINGLE write (fewer keychain ops = smaller window for the OS to
 *      kill the process mid-persist and lose a rotated refresh token, which
 *      with reuse-detection ON revokes the whole session family on next launch).
 *
 *   2. CORRUPTION. The head key is the atomic commit and is written LAST;
 *      oversized values write to a FRESH generation first. An interrupted write
 *      must therefore leave the PREVIOUS fully-valid value on disk, never a
 *      partial/corrupt blob (the old delete-first chunker's failure mode).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// In-memory SecureStore that ENFORCES the 2048-byte limit (the production
// failure mode) so a regression to oversized single-key storage is caught.
const store = new Map<string, string>();
const LIMIT = 2048;

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async (key: string) => (store.has(key) ? store.get(key)! : null)),
  setItemAsync: vi.fn(async (key: string, value: string) => {
    if (Buffer.byteLength(value, "utf8") > LIMIT) throw new Error("SecureStore value too large");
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
// lib/supabase imports the auth `debug` diagnostic, which imports Sentry; mock
// it so this test doesn't drag in the real @sentry/react-native native module.
vi.mock("@sentry/react-native", () => ({ captureMessage: vi.fn() }));

// The module reads these at import time and throws without them.
process.env.EXPO_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ auth: {} }) }));

// Dynamic import: a static import is hoisted above the env assignments above,
// so the module would throw on missing env. Import after env is set.
let ExpoSecureStoreAdapter: typeof import("../../lib/supabase").ExpoSecureStoreAdapter;
let SecureStore: typeof import("expo-secure-store");
beforeEach(async () => {
  store.clear();
  vi.clearAllMocks();
  ({ ExpoSecureStoreAdapter } = await import("../../lib/supabase"));
  SecureStore = await import("expo-secure-store");
});
afterEach(() => vi.restoreAllMocks());

describe("ExpoSecureStoreAdapter (chunked SecureStore)", () => {
  it("stores a typical ~1.9 KB session in a SINGLE write (no chunking)", async () => {
    const session = "{" + "x".repeat(1900) + "}"; // ~1.9 KB, under the limit
    await ExpoSecureStoreAdapter.setItem("sb-ref-auth-token", session);
    expect(store.size).toBe(1); // one key, not a head + chunks
    expect(store.get("sb-ref-auth-token")).toBe(session); // verbatim, no `chunked:` head
    expect(await ExpoSecureStoreAdapter.getItem("sb-ref-auth-token")).toBe(session);
  });

  it("round-trips a value larger than the 2048-byte limit via chunks", async () => {
    const big = "x".repeat(6000); // ~6 KB, well over the limit
    await ExpoSecureStoreAdapter.setItem("sb-ref-auth-token", big);
    expect(store.get("sb-ref-auth-token")).toMatch(/^chunked:\d+:\d+$/); // gen'd head
    expect(await ExpoSecureStoreAdapter.getItem("sb-ref-auth-token")).toBe(big);
  });

  it("round-trips a small value verbatim (no chunk head)", async () => {
    await ExpoSecureStoreAdapter.setItem("k", "small");
    expect(store.get("k")).toBe("small");
    expect(await ExpoSecureStoreAdapter.getItem("k")).toBe("small");
  });

  it("returns null for an absent key", async () => {
    expect(await ExpoSecureStoreAdapter.getItem("missing")).toBeNull();
  });

  it("reads a LEGACY `chunked:<count>` blob (already-persisted sessions)", async () => {
    // Simulate a session written by the previous adapter version.
    store.set("k.0", "a".repeat(1800));
    store.set("k.1", "b".repeat(1800));
    store.set("k", "chunked:2");
    expect(await ExpoSecureStoreAdapter.getItem("k")).toBe("a".repeat(1800) + "b".repeat(1800));
  });

  it("removeItem clears the head and every chunk of both generations", async () => {
    await ExpoSecureStoreAdapter.setItem("k", "y".repeat(6000));
    await ExpoSecureStoreAdapter.removeItem("k");
    expect(store.size).toBe(0);
    expect(await ExpoSecureStoreAdapter.getItem("k")).toBeNull();
  });

  it("overwriting a long value with a shorter one leaves no corrupting tail", async () => {
    await ExpoSecureStoreAdapter.setItem("k", "a".repeat(6000)); // chunked, gen 0
    await ExpoSecureStoreAdapter.setItem("k", "b".repeat(1500)); // single write
    expect(await ExpoSecureStoreAdapter.getItem("k")).toBe("b".repeat(1500));
    // The old gen-0 chunks must be gone, not lingering to corrupt a later read.
    expect(store.has("k.0.0")).toBe(false);
  });

  it("toggles generation so a chunked overwrite never reuses the live chunk keys", async () => {
    await ExpoSecureStoreAdapter.setItem("k", "a".repeat(6000)); // gen 0
    expect(store.get("k")).toMatch(/^chunked:0:/);
    await ExpoSecureStoreAdapter.setItem("k", "c".repeat(6000)); // must go to gen 1
    expect(store.get("k")).toMatch(/^chunked:1:/);
    expect(await ExpoSecureStoreAdapter.getItem("k")).toBe("c".repeat(6000));
  });

  it("an interrupted chunked write leaves the PREVIOUS value fully intact (commit-last)", async () => {
    // A complete session is on disk (single write).
    const good = "{" + "g".repeat(1900) + "}";
    await ExpoSecureStoreAdapter.setItem("k", good);

    // The next write is large (chunked) but the process dies mid-write: fail the
    // setItemAsync that would write the head (the commit), after the chunks.
    let writes = 0;
    vi.mocked(SecureStore.setItemAsync).mockImplementation(async (key: string, value: string) => {
      writes += 1;
      // Let the new gen-1 chunks land, then die on the head commit.
      if (key === "k") throw new Error("killed before commit");
      store.set(key, value);
    });
    await expect(ExpoSecureStoreAdapter.setItem("k", "n".repeat(6000))).rejects.toThrow();
    expect(writes).toBeGreaterThan(0);

    // The OLD value must still read back perfectly — the head never flipped, so
    // it still points at the intact previous (single-write) value.
    expect(await ExpoSecureStoreAdapter.getItem("k")).toBe(good);
  });
});
