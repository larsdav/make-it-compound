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
import { detectOrphanedPlaidItems } from "@/src/workers/cron/cost-alerts";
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
});
