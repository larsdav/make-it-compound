/**
 * Tests for the "crons" bug-fix group (coordinated audit sweep):
 *
 *   #22 renewal-reminder.ts — the ARL renewal-disclosure amount is tier-aware
 *       (a Compound Plus annual sub renews at $169, not the Base $99 constant).
 *   #23 stale-items.ts      — a single user's executeDecision throw no longer
 *       aborts the whole keyset sweep (per-user try/catch isolation).
 *   #48 trial-emails.ts     — sweepExpiredCardFreeTrials() is an idempotent
 *       backstop that flips every expired, uncovered, card-free trial to
 *       cancelled (independent of the one-shot day_7 email flip).
 *   #49 cost-alerts.ts      — the orphaned-Plaid-Item detector no longer files
 *       a still-entitled owner (coach / household / sponsored-seat coverage)
 *       as an orphan.
 */

import fs from "fs";
import path from "path";

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

/* eslint-disable @typescript-eslint/no-explicit-any */

// audit-core is dynamically imported by stale-items' writeAudit — stub it so
// the tamper-chain writer isn't exercised here.
jest.mock("@/lib/audit-core", () => ({
  insertAuditRowWithEnv: jest.fn().mockResolvedValue(undefined),
}));

// cost-alerts' orphan detector re-checks entitlement via the reaper's shared
// helper; drive it directly rather than standing up coach/household/seat rows.
const mockIsEntitledToApp = jest.fn<Promise<boolean>, any[]>();
jest.mock("@/lib/billing/entitlement", () => ({
  isEntitledToApp: (...a: any[]) => mockIsEntitledToApp(...a),
}));

// Keep the analytics seam inert.
jest.mock("@/lib/analytics/metric", () => ({
  writeMetric: jest.fn(),
}));

import { renewalAmountUsd } from "@/src/workers/cron/renewal-reminder";
import { runStaleItemDetector } from "@/src/workers/cron/stale-items";
import { sweepExpiredCardFreeTrials } from "@/src/workers/cron/trial-emails";
import { detectOrphanedPlaidItems, detectUnknownItemWebhooks } from "@/src/workers/cron/cost-alerts";
import {
  PRICE_ANNUAL_USD,
  PRICE_PLUS_ANNUAL_USD,
} from "@/app/(main)/_home/pricing-constants";

const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(() => {
  jest.clearAllMocks();
});

// ── #22 ──────────────────────────────────────────────────────────────────────
describe("renewalAmountUsd — ARL disclosure amount is tier-aware", () => {
  it("quotes the Plus annual price for a plan_tier='plus' subscriber", () => {
    expect(renewalAmountUsd("plus")).toBe(PRICE_PLUS_ANNUAL_USD);
    // The bug: a Plus annual renewal ($169) was disclosed at the Base $99.
    expect(renewalAmountUsd("plus")).not.toBe(PRICE_ANNUAL_USD);
  });

  it("quotes the Base annual price for the base tier", () => {
    expect(renewalAmountUsd("base")).toBe(PRICE_ANNUAL_USD);
  });

  it("falls back to the Base annual price for null/undefined tier", () => {
    expect(renewalAmountUsd(null)).toBe(PRICE_ANNUAL_USD);
    expect(renewalAmountUsd(undefined)).toBe(PRICE_ANNUAL_USD);
  });
});

// ── #23 ──────────────────────────────────────────────────────────────────────
describe("runStaleItemDetector — per-user error isolation", () => {
  it("continues the sweep when one user's executeDecision throws", async () => {
    const env = createMockEnv();
    // Two re-engage candidates (~25d idle → 21 < days <= 30 → reengage).
    const idle25d = new Date(Date.now() - 25 * DAY_MS).toISOString();
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [
        { user_id: "u1", last_active_at: idle25d, plaid_item_id: "item-a", subscription_status: "active" },
        { user_id: "u2", last_active_at: idle25d, plaid_item_id: "item-b", subscription_status: "active" },
      ],
      meta: {},
      success: true,
    });
    // First user's re-engage enqueue throws; the sweep must isolate and continue.
    env.EMAIL_QUEUE.send
      .mockRejectedValueOnce(new Error("transient queue failure"))
      .mockResolvedValue(undefined);

    await expect(runStaleItemDetector(env as any)).resolves.toBeUndefined();
    // Both users were attempted — the throw on u1 did not abort before u2.
    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(2);
  });
});

// ── #48 ──────────────────────────────────────────────────────────────────────
describe("sweepExpiredCardFreeTrials — idempotent expired-trial reconciliation", () => {
  it("issues the guarded, coverage-excluding UPDATE and returns rows flipped", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 3 } });

    const flipped = await sweepExpiredCardFreeTrials(env as any);
    expect(flipped).toBe(3);

    const sql = env.DB_CORE.prepare.mock.calls[0][0] as string;
    expect(sql).toMatch(/UPDATE subscriptions/);
    expect(sql).toMatch(/status\s*=\s*'cancelled'/);
    expect(sql).toMatch(/status = 'trialing'/);          // only touches trials
    expect(sql).toMatch(/billing_subscription_ref IS NULL/); // never Paddle-owned
    expect(sql).toMatch(/trial_ends_at < \?/);           // only expired
    expect(sql).toMatch(/NOT EXISTS/);                   // household-coverage exclusion
    expect(sql).toMatch(/os\.status = 'active'/);
    // The flip MUST stamp entitlement_lost_at (set-once via COALESCE): a
    // cancelled row with a NULL stamp is invisible to the entitlement reaper's
    // pre-filter, so the user's Plaid items would bill forever (2026-07-22
    // prod finding; backfill migration 0146).
    expect(sql).toMatch(/entitlement_lost_at = COALESCE\(entitlement_lost_at, trial_ends_at\)/);

    // Both binds are the same "now" ISO (expiry cutoff + owner-trial compare).
    const binds = env.DB_CORE._stmt.bind.mock.calls[0];
    expect(binds).toHaveLength(2);
    expect(binds[0]).toBe(binds[1]);
    expect(binds[0]).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("returns 0 when meta.changes is absent (no rows matched)", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: {} });
    expect(await sweepExpiredCardFreeTrials(env as any)).toBe(0);
  });

  it("the one-shot day_7 flip stamps entitlement_lost_at too (source guard)", () => {
    // The day_7 flip runs deep inside sendStage's email loop, so pin the SQL at
    // the source level like the engagement-eligibility real-SQL guard. Same
    // invariant as the sweep assertion above: an unstamped cancelled row is
    // invisible to the entitlement reaper forever.
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/workers/cron/trial-emails.ts"),
      "utf8",
    );
    const day7Update = src.slice(src.indexOf('stage === "day_7"'));
    expect(day7Update).toMatch(
      /entitlement_lost_at = COALESCE\(entitlement_lost_at, trial_ends_at, strftime/,
    );
  });
});

// ── #49 ──────────────────────────────────────────────────────────────────────
describe("detectOrphanedPlaidItems — entitlement filter", () => {
  it("skips a still-entitled owner and files only true orphans", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [
        {
          plaid_item_id: "orphan-item",
          user_id: "orphan-user",
          subscription_status: "cancelled",
          trial_ends_at: null,
          current_period_ends_at: null,
          entitlement_lost_at: "2026-06-01T00:00:00Z",
        },
        {
          plaid_item_id: "covered-item",
          user_id: "entitled-user",
          subscription_status: "cancelled",
          trial_ends_at: null,
          current_period_ends_at: null,
          entitlement_lost_at: "2026-06-01T00:00:00Z",
        },
      ],
      meta: {},
      success: true,
    });
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
    // entitled-user is covered (coach/household/seat); orphan-user is not.
    mockIsEntitledToApp.mockImplementation((_env: unknown, userId: string) =>
      Promise.resolve(userId === "entitled-user"),
    );

    const alerts: any[] = [];
    await detectOrphanedPlaidItems(env as any, alerts);

    // Both candidates were entitlement-checked.
    expect(mockIsEntitledToApp).toHaveBeenCalledTimes(2);
    // Only the true orphan was inserted (a single INSERT run).
    expect(env.DB_CORE._stmt.run).toHaveBeenCalledTimes(1);
    const insertBinds = env.DB_CORE._stmt.bind.mock.calls.find(
      (c: any[]) => typeof c[0] === "string" && c[0].startsWith("orphan-item-"),
    );
    expect(insertBinds).toBeDefined();
    // The entitled user's live connection is never filed as an orphan.
    const filedEntitled = env.DB_CORE._stmt.bind.mock.calls.some((c: any[]) =>
      c.includes("covered-item"),
    );
    expect(filedEntitled).toBe(false);
    // Exactly one new-orphan alert, counting only the real orphan.
    expect(alerts).toHaveLength(1);
    expect(alerts[0].observed).toBe(1);
  });

  it("files nothing when every cancelled/paused owner is still entitled", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [
        {
          plaid_item_id: "covered-item",
          user_id: "entitled-user",
          subscription_status: "paused",
          trial_ends_at: null,
          current_period_ends_at: null,
          entitlement_lost_at: null,
        },
      ],
      meta: {},
      success: true,
    });
    mockIsEntitledToApp.mockResolvedValue(true);

    const alerts: any[] = [];
    await detectOrphanedPlaidItems(env as any, alerts);

    expect(env.DB_CORE._stmt.run).not.toHaveBeenCalled();
    expect(alerts).toHaveLength(0);
  });

  // Perf audit 2026-07-10 (cost-alerts.ts fix #4): the candidate SELECT
  // gained a LIMIT (no silent caps — warn when it's possibly truncating),
  // and the entitlement re-check loop moved from fully sequential to
  // chunked Promise.all so a large backlog doesn't serialize hundreds of
  // isEntitledToApp round trips.
  it("caps the candidate scan at 300 and warns when exactly 300 rows come back", async () => {
    const env = createMockEnv();
    const rows = Array.from({ length: 300 }, (_, i) => ({
      plaid_item_id: `item-${i}`,
      user_id: `user-${i}`,
      subscription_status: "cancelled",
      trial_ends_at: null,
      current_period_ends_at: null,
      entitlement_lost_at: "2026-06-01T00:00:00Z",
    }));
    env.DB_CORE._stmt.all.mockResolvedValue({ results: rows, meta: {}, success: true });
    // Everyone entitled — this test is about the scan cap/warning, not filing.
    mockIsEntitledToApp.mockResolvedValue(true);

    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const alerts: any[] = [];
      await detectOrphanedPlaidItems(env as any, alerts);

      const sql = (env.DB_CORE.prepare as jest.Mock).mock.calls[0]?.[0] as string;
      expect(sql).toMatch(/LIMIT \?/);
      // Bound scan limit (ORPHAN_CANDIDATES_LIMIT in cost-alerts.ts, not exported).
      expect(env.DB_CORE._stmt.bind).toHaveBeenCalledWith(300);
      expect(mockIsEntitledToApp).toHaveBeenCalledTimes(300);

      const warned = warnSpy.mock.calls.some(
        (c) => typeof c[0] === "string" && c[0].includes("orphan_candidates_truncated"),
      );
      expect(warned).toBe(true);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("does not warn when the candidate count is under the scan limit", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [
        {
          plaid_item_id: "item-0", user_id: "user-0", subscription_status: "cancelled",
          trial_ends_at: null, current_period_ends_at: null, entitlement_lost_at: null,
        },
      ],
      meta: {}, success: true,
    });
    mockIsEntitledToApp.mockResolvedValue(true);

    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await detectOrphanedPlaidItems(env as any, []);
      const warned = warnSpy.mock.calls.some(
        (c) => typeof c[0] === "string" && c[0].includes("orphan_candidates_truncated"),
      );
      expect(warned).toBe(false);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("chunks the entitlement re-check (10 at a time) without dropping or misfiling candidates across chunk boundaries", async () => {
    const env = createMockEnv();
    // 25 candidates span 3 chunks (10 + 10 + 5). Mark every 3rd entitled so
    // orphans land on both chunk-interior and chunk-boundary positions.
    const rows = Array.from({ length: 25 }, (_, i) => ({
      plaid_item_id: `item-${i}`,
      user_id: `user-${i}`,
      subscription_status: "cancelled",
      trial_ends_at: null,
      current_period_ends_at: null,
      entitlement_lost_at: "2026-06-01T00:00:00Z",
    }));
    env.DB_CORE._stmt.all.mockResolvedValue({ results: rows, meta: {}, success: true });
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
    const entitledUserIds = new Set(rows.filter((_, i) => i % 3 === 0).map((r) => r.user_id)); // 9 entitled
    mockIsEntitledToApp.mockImplementation((_env: unknown, userId: string) =>
      Promise.resolve(entitledUserIds.has(userId)),
    );

    const alerts: any[] = [];
    await detectOrphanedPlaidItems(env as any, alerts);

    expect(mockIsEntitledToApp).toHaveBeenCalledTimes(25);
    const expectedOrphans = rows.length - entitledUserIds.size; // 16
    expect(alerts).toHaveLength(1);
    expect(alerts[0].observed).toBe(expectedOrphans);
    expect(env.DB_CORE._stmt.run).toHaveBeenCalledTimes(expectedOrphans);
    // Spot-check a non-entitled candidate at the START of chunk 2 (index 10;
    // index 9, the last of chunk 1, is entitled since 9 % 3 === 0) was still
    // correctly filed as an orphan — proving the chunk boundary doesn't drop
    // or misalign candidates.
    const filedBoundaryOrphan = env.DB_CORE._stmt.bind.mock.calls.some((c: any[]) =>
      c.includes("item-10"),
    );
    expect(filedBoundaryOrphan).toBe(true);
  });
});

// ── detectUnknownItemWebhooks ────────────────────────────────────────────────
//
// The inverse of every other Plaid detector: an Item live at PLAID with no
// plaid_items row here. We hold no access_token, so /item/remove is
// impossible and only Plaid support can stop the billing — which makes an
// explicit alert the only way it surfaces. Prod item qkbdQvxE… sat in this
// state from 2026-05-22 to 07-27, visible only as repeating
// `plaid_item_not_found_skip` log noise.

describe("detectUnknownItemWebhooks — Items billing with no local row", () => {
  /** webhook_events (DB_AUDIT) grouped rows, then the plaid_items (DB_CORE)
   *  ownership lookup — the two .all() calls the detector makes, in order. */
  function armEnv(
    seen: Array<{ item_id: string; n: number; last_seen: string }>,
    owned: string[],
  ) {
    const env = createMockEnv();
    env.DB_AUDIT._stmt.all.mockResolvedValue({ results: seen, meta: {}, success: true });
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: owned.map((item_id) => ({ item_id })),
      meta: {}, success: true,
    });
    return env;
  }

  it("alerts only for item_ids with no plaid_items row", async () => {
    const env = armEnv(
      [
        { item_id: "known-item",   n: 3,  last_seen: "2026-07-27T10:00:00Z" },
        { item_id: "stranded-item", n: 44, last_seen: "2026-07-27T10:12:43Z" },
      ],
      ["known-item"],
    );

    const alerts: any[] = [];
    await detectUnknownItemWebhooks(env as any, alerts);

    expect(alerts).toHaveLength(1);
    expect(alerts[0].metric).toBe("plaid_unknown_item_webhooks");
    expect(alerts[0].observed).toBe(1);
    expect(alerts[0].body).toContain("stranded-item");
    expect(alerts[0].body).not.toContain("known-item");
  });

  // A 'disconnected' row still means we hold the token and already revoked —
  // that Item is accounted for, not stranded. Matching on status would refile
  // every cleanly-disconnected bank as un-removable.
  it("treats a disconnected row as owned, not stranded", async () => {
    const env = armEnv(
      [{ item_id: "disconnected-item", n: 2, last_seen: "2026-07-27T10:00:00Z" }],
      ["disconnected-item"],
    );

    const alerts: any[] = [];
    await detectUnknownItemWebhooks(env as any, alerts);
    expect(alerts).toHaveLength(0);
  });

  it("stays silent when every Item is accounted for", async () => {
    const env = armEnv([{ item_id: "a", n: 1, last_seen: "2026-07-27T10:00:00Z" }], ["a"]);
    const alerts: any[] = [];
    await detectUnknownItemWebhooks(env as any, alerts);
    expect(alerts).toHaveLength(0);
  });

  it("does not run the ownership lookup when no webhooks landed in the window", async () => {
    const env = armEnv([], []);
    const alerts: any[] = [];
    await detectUnknownItemWebhooks(env as any, alerts);
    expect(alerts).toHaveLength(0);
    expect(env.DB_CORE._stmt.all).not.toHaveBeenCalled();
  });
});
