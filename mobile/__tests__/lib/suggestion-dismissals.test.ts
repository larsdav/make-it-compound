/**
 * lib/suggestion-dismissals — persisted ✕-dismissals for the bulk-categorize
 * banner. Contracts: corrupt/legacy blobs read as empty (fail-open), the map
 * is capped by evicting the OLDEST dismissals (SecureStore's 2048-byte value
 * limit), and the round-trip through SecureStore never throws.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { store } = vi.hoisted(() => ({ store: new Map<string, string>() }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async (k: string) => store.get(k) ?? null),
  setItemAsync: vi.fn(async (k: string, v: string) => void store.set(k, v)),
}));

import {
  addDismissal,
  dismissMerchant,
  loadDismissedMerchants,
  parseDismissals,
  MAX_DISMISSALS,
} from "../../lib/suggestion-dismissals";

beforeEach(() => store.clear());

describe("parseDismissals", () => {
  it("reads a valid map", () => {
    expect(parseDismissals('{"Starbucks":123}')).toEqual({ Starbucks: 123 });
  });

  it("fails open to empty on corrupt / legacy / wrong-shape blobs", () => {
    expect(parseDismissals(null)).toEqual({});
    expect(parseDismissals("not json")).toEqual({});
    expect(parseDismissals('["Starbucks"]')).toEqual({});
    expect(parseDismissals('"Starbucks"')).toEqual({});
    expect(parseDismissals('{"Starbucks":"yesterday"}')).toEqual({});
  });
});

describe("addDismissal", () => {
  it("adds a merchant with its timestamp", () => {
    expect(addDismissal({}, "Shell", 100)).toEqual({ Shell: 100 });
  });

  it("evicts the OLDEST entries beyond the cap", () => {
    let map: Record<string, number> = {};
    for (let i = 0; i < MAX_DISMISSALS; i++) map = addDismissal(map, `m${i}`, i);
    map = addDismissal(map, "newest", 10_000);
    expect(Object.keys(map)).toHaveLength(MAX_DISMISSALS);
    expect(map.newest).toBe(10_000);
    expect(map.m0).toBeUndefined(); // oldest evicted
    expect(map.m1).toBeDefined();
  });

  it("re-dismissing refreshes the timestamp instead of duplicating", () => {
    const map = addDismissal(addDismissal({}, "Shell", 100), "Shell", 200);
    expect(map).toEqual({ Shell: 200 });
  });
});

describe("SecureStore round-trip", () => {
  it("persists a dismissal and reads it back as a set", async () => {
    await dismissMerchant("Starbucks");
    await dismissMerchant("Shell");
    const set = await loadDismissedMerchants();
    expect(set.has("Starbucks")).toBe(true);
    expect(set.has("Shell")).toBe(true);
    expect(set.size).toBe(2);
  });

  it("reads empty (not a throw) when the stored blob is corrupt", async () => {
    store.set("mic-bulk-suggestion-dismissed", "{{{");
    await expect(loadDismissedMerchants()).resolves.toEqual(new Set());
  });
});
