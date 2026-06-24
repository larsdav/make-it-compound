/**
 * Tests for lib/mutations/home-value.ts — the invariant that matters most:
 * an active MANUAL OVERRIDE must never have its balance clobbered by a fresh
 * AVM estimate (the estimate is still recorded for history). Also covers the
 * eligibility guard (non-property / unlinked rows return null/0).
 */

import {
  dbApplyHomeValueRefresh,
  dbGetHomeValueLink,
} from "@/lib/mutations/home-value";
import { mockD1Database } from "../../../__mocks__/cfEnvMock";
import type { HomeValueEstimate } from "@/lib/home-value";

const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACCT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01";

const ESTIMATE: HomeValueEstimate = {
  valueCents: 50_000_000,
  rangeLowCents: 48_000_000,
  rangeHighCents: 52_000_000,
  confidence: null,
  asOf: "2026-06-24T00:00:00.000Z",
  providerRef: "prop_x",
};

function linkRow(override: boolean) {
  return {
    id: ACCT,
    home_value_provider: "rentcast",
    home_value_provider_ref: "prop_x",
    home_value_auto_sync: 1,
    home_value_is_manual_override: override ? 1 : 0,
    home_value_last_synced_at: null,
    current_balance_cents: 40_000_000,
  };
}

describe("dbGetHomeValueLink", () => {
  it("returns null for an ineligible / not-owned account", async () => {
    const db = mockD1Database();
    db._stmt.first.mockResolvedValueOnce(null);
    expect(await dbGetHomeValueLink(db as never, USER, ACCT)).toBeNull();
  });
});

describe("dbApplyHomeValueRefresh", () => {
  it("records history AND updates the balance when not overridden", async () => {
    const db = mockD1Database();
    db._stmt.first.mockResolvedValueOnce(linkRow(false));
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });

    const updated = await dbApplyHomeValueRefresh(db as never, USER, ACCT, ESTIMATE, "rentcast", "auto");

    expect(updated).toBe(true);
    // Two writes: the estimate INSERT and the balance UPDATE.
    expect(db._stmt.run).toHaveBeenCalledTimes(2);
  });

  it("records history but SKIPS the balance write under a manual override", async () => {
    const db = mockD1Database();
    db._stmt.first.mockResolvedValueOnce(linkRow(true));
    db._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });

    const updated = await dbApplyHomeValueRefresh(db as never, USER, ACCT, ESTIMATE, "rentcast", "auto");

    expect(updated).toBe(false);
    // Only the estimate INSERT runs — the balance UPDATE is skipped.
    expect(db._stmt.run).toHaveBeenCalledTimes(1);
  });

  it("returns false without writing when the account isn't an eligible link", async () => {
    const db = mockD1Database();
    db._stmt.first.mockResolvedValueOnce(null);

    const updated = await dbApplyHomeValueRefresh(db as never, USER, ACCT, ESTIMATE, "rentcast", "manual_refresh");

    expect(updated).toBe(false);
    expect(db._stmt.run).not.toHaveBeenCalled();
  });
});
