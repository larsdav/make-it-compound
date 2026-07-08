/**
 * Tests for lib/coach/payments-recurring.ts — the recurring-retainer invoice
 * generator (v1 track-only). We drive the SERIES query directly and assert:
 *   - a series that's a full interval old generates the next invoice
 *   - a series younger than its interval does NOT generate (idempotency anchor)
 *   - a VOIDED last invoice pauses the chain
 *   - an inactive coach↔client connection is skipped
 *   - month vs year interval math (calendar-correct)
 *   - a prior run's failed send leaves an unsent draft that is RESUMED (send
 *     retried) instead of cloned again — no one-orphan-per-day pile-up
 *   - the cross-run KV advisory lock: a held lock skips the whole run; a normal
 *     run acquires a TTL'd lock and releases it (even when the run throws); a
 *     KV outage fails open
 *
 * `runRecurringInvoiceGenerator(nowMs)` takes an injectable clock, so no fake
 * timers are needed. Per DUE series the generator now runs TWO `.first`
 * lookups in order: (1) active-connection check, (2) pending unsent-draft
 * check — tests sequence them with mockResolvedValueOnce.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

// The generator reuses the mutation helpers; stub them so we assert WHICH
// series it decides to bill without exercising the full insert/send path.
const dbIssueCoachInvoice = jest.fn();
const dbSendCoachInvoice  = jest.fn().mockResolvedValue({ ok: true, data: { id: "new-inv" } });

jest.mock("@/lib/mutations/coach-payments", () => ({
  dbIssueCoachInvoice: (...a: unknown[]) => dbIssueCoachInvoice(...a),
  dbSendCoachInvoice:  (...a: unknown[]) => dbSendCoachInvoice(...a),
}));

// Plan-tier gate: default-eligible + feature-on so the core generator tests
// exercise the billing path. Individual tests below flip these to assert the
// gate stops generation.
const coachCanUsePayments        = jest.fn();
const coachPaymentsFeatureEnabled = jest.fn();
jest.mock("@/lib/coach/payments-access", () => ({
  coachCanUsePayments:         (...a: unknown[]) => coachCanUsePayments(...a),
  coachPaymentsFeatureEnabled: (...a: unknown[]) => coachPaymentsFeatureEnabled(...a),
}));

import {
  runRecurringInvoiceGenerator,
  addInterval,
  RUN_LOCK_KEY,
  RUN_LOCK_TTL_SECONDS,
} from "@/lib/coach/payments-recurring";

const stmt = env.DB_CORE._stmt;

/** now = 2026-07-01T00:00:00Z */
const NOW = Date.parse("2026-07-01T00:00:00.000Z");

function seriesRow(overrides: Record<string, unknown> = {}) {
  return {
    coach_id: "c1",
    client_user_id: "u1",
    service_id: "svc1",
    recurring_interval: "month",
    last_issued_at: "2026-06-01T00:00:00.000Z", // 1 month before NOW → due
    last_status: "sent",
    memo: "Monthly retainer",
    pay_link_url: "http://pay/link",
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });
  stmt.first.mockResolvedValue(null);
  env.KV_CACHE.get.mockResolvedValue(null);
  env.KV_CACHE.put.mockResolvedValue(undefined);
  env.KV_CACHE.delete.mockResolvedValue(undefined);
  dbIssueCoachInvoice.mockResolvedValue({ ok: true, data: { id: "new-inv" } });
  dbSendCoachInvoice.mockResolvedValue({ ok: true, data: { id: "new-inv" } });
  coachCanUsePayments.mockResolvedValue(true);
  coachPaymentsFeatureEnabled.mockReturnValue(true);
});

describe("runRecurringInvoiceGenerator", () => {
  it("generates the next invoice for a monthly series that's due, carrying memo + pay link", async () => {
    stmt.all.mockResolvedValueOnce({ results: [seriesRow()], meta: {}, success: true });
    stmt.first.mockResolvedValueOnce({ x: 1 }); // connection active (pending-draft check → default null)

    const res = await runRecurringInvoiceGenerator(NOW);

    expect(res).toEqual({ seriesChecked: 1, generated: 1, resumed: 0, failed: 0 });
    expect(dbIssueCoachInvoice).toHaveBeenCalledWith(expect.objectContaining({
      coachId: "c1", clientUserId: "u1", serviceId: "svc1",
      memo: "Monthly retainer", payLinkUrl: "http://pay/link",
    }));
    // The clone is issued WITHOUT an explicit amount — the mutation re-snapshots
    // the live service price.
    expect(dbIssueCoachInvoice.mock.calls[0][0]).not.toHaveProperty("amountCents");
    expect(dbSendCoachInvoice).toHaveBeenCalledWith("c1", "new-inv");
  });

  it("does NOT generate when the series is younger than its interval (idempotency anchor)", async () => {
    // last invoice is only ~2 weeks old → not a full month
    stmt.all.mockResolvedValueOnce({
      results: [seriesRow({ last_issued_at: "2026-06-20T00:00:00.000Z" })],
      meta: {}, success: true,
    });
    const res = await runRecurringInvoiceGenerator(NOW);
    expect(res.generated).toBe(0);
    expect(dbIssueCoachInvoice).not.toHaveBeenCalled();
    // Never even checks the connection (or a pending draft) — bailed on the
    // interval gate. Also proves a coach's manual unsent draft is left alone
    // while the series isn't due.
    expect(stmt.first).not.toHaveBeenCalled();
  });

  it("pauses the chain when the last invoice was VOIDED", async () => {
    stmt.all.mockResolvedValueOnce({
      results: [seriesRow({ last_status: "void" })],
      meta: {}, success: true,
    });
    const res = await runRecurringInvoiceGenerator(NOW);
    expect(res.generated).toBe(0);
    expect(dbIssueCoachInvoice).not.toHaveBeenCalled();
  });

  it("skips a series whose connection is no longer active", async () => {
    stmt.all.mockResolvedValueOnce({ results: [seriesRow()], meta: {}, success: true });
    stmt.first.mockResolvedValueOnce(null); // connection lookup misses
    const res = await runRecurringInvoiceGenerator(NOW);
    expect(res.generated).toBe(0);
    expect(dbIssueCoachInvoice).not.toHaveBeenCalled();
    // Bailed before the pending-draft lookup — connection is checked first.
    expect(stmt.first).toHaveBeenCalledTimes(1);
  });

  it("treats a yearly series as due only after a full year", async () => {
    // 1 month old yearly retainer → NOT due
    stmt.all.mockResolvedValueOnce({
      results: [seriesRow({ recurring_interval: "year", last_issued_at: "2026-06-01T00:00:00.000Z" })],
      meta: {}, success: true,
    });
    const notDue = await runRecurringInvoiceGenerator(NOW);
    expect(notDue.generated).toBe(0);

    // 13 months old yearly retainer → due
    jest.clearAllMocks();
    dbIssueCoachInvoice.mockResolvedValue({ ok: true, data: { id: "new-inv" } });
    dbSendCoachInvoice.mockResolvedValue({ ok: true, data: { id: "new-inv" } });
    stmt.all.mockResolvedValueOnce({
      results: [seriesRow({ recurring_interval: "year", last_issued_at: "2025-06-01T00:00:00.000Z" })],
      meta: {}, success: true,
    });
    stmt.first.mockResolvedValueOnce({ x: 1 });
    const due = await runRecurringInvoiceGenerator(NOW);
    expect(due.generated).toBe(1);
  });

  // ── Month-end anchor: the next cycle must land in the very next month, never
  //    skip a short one (Jan 31 → Feb 28, not Mar 3). Regression for audit #12.
  it("does NOT skip February for a series anchored on Jan 31 (bills on the clamped month-end)", async () => {
    // Anchor Jan 31 → next due clamps to Feb 28. Before the fix addInterval
    // returned Mar 3, so at Feb 28 the series looked NOT due and February's
    // invoice was silently skipped.
    stmt.all.mockResolvedValueOnce({
      results: [seriesRow({ last_issued_at: "2026-01-31T00:00:00.000Z" })],
      meta: {}, success: true,
    });
    stmt.first.mockResolvedValueOnce({ x: 1 }); // connection active
    const res = await runRecurringInvoiceGenerator(Date.parse("2026-02-28T12:00:00.000Z"));
    expect(res.generated).toBe(1);
    expect(dbIssueCoachInvoice).toHaveBeenCalled();
  });

  it("is not yet due the day before the clamped month-end anchor (Jan 31 anchor, Feb 27)", async () => {
    stmt.all.mockResolvedValueOnce({
      results: [seriesRow({ last_issued_at: "2026-01-31T00:00:00.000Z" })],
      meta: {}, success: true,
    });
    const res = await runRecurringInvoiceGenerator(Date.parse("2026-02-27T12:00:00.000Z"));
    expect(res.generated).toBe(0);
    expect(dbIssueCoachInvoice).not.toHaveBeenCalled();
  });

  it("counts a failed issue without generating, and continues", async () => {
    stmt.all.mockResolvedValueOnce({
      results: [seriesRow(), seriesRow({ client_user_id: "u2" })],
      meta: {}, success: true,
    });
    stmt.first // per series: connection, then pending-draft
      .mockResolvedValueOnce({ x: 1 }).mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ x: 1 }).mockResolvedValueOnce(null);
    dbIssueCoachInvoice
      .mockResolvedValueOnce({ ok: false, code: "not_connected_client" }) // first fails
      .mockResolvedValueOnce({ ok: true, data: { id: "inv-2" } });        // second ok
    const res = await runRecurringInvoiceGenerator(NOW);
    expect(res).toEqual({ seriesChecked: 2, generated: 1, resumed: 0, failed: 1 });
  });

  it("only queries recurring, non-archived services with an issued anchor", async () => {
    stmt.all.mockResolvedValueOnce({ results: [], meta: {}, success: true });
    await runRecurringInvoiceGenerator(NOW);
    const sql = (env.DB_CORE.prepare as jest.Mock).mock.calls[0][0] as string;
    expect(sql).toMatch(/s\.kind = 'recurring'/);
    expect(sql).toMatch(/s\.archived_at IS NULL/);
    expect(sql).toMatch(/i\.issued_at IS NOT NULL/);
    expect(sql).toMatch(/MAX\(i\.issued_at\)/);
  });

  it("no-ops entirely when the feature kill-switch is off (never queries, never locks)", async () => {
    coachPaymentsFeatureEnabled.mockReturnValue(false);
    const res = await runRecurringInvoiceGenerator(NOW);
    expect(res).toEqual({ seriesChecked: 0, generated: 0, resumed: 0, failed: 0 });
    // Bailed before the series query AND before touching the lock.
    expect(env.DB_CORE.prepare as jest.Mock).not.toHaveBeenCalled();
    expect(env.KV_CACHE.get).not.toHaveBeenCalled();
    expect(dbIssueCoachInvoice).not.toHaveBeenCalled();
  });

  it("skips a due series whose coach is no longer on the Pro plan", async () => {
    stmt.all.mockResolvedValueOnce({ results: [seriesRow()], meta: {}, success: true });
    coachCanUsePayments.mockResolvedValue(false); // coach downgraded
    const res = await runRecurringInvoiceGenerator(NOW);
    expect(res.generated).toBe(0);
    expect(dbIssueCoachInvoice).not.toHaveBeenCalled();
    // Never even checks the connection — bailed on the plan gate.
    expect(stmt.first).not.toHaveBeenCalled();
  });

  it("resolves the Pro-plan gate once per coach across many series", async () => {
    // Two due series for the SAME coach → one eligibility lookup, both billed.
    stmt.all.mockResolvedValueOnce({
      results: [seriesRow(), seriesRow({ client_user_id: "u2" })],
      meta: {}, success: true,
    });
    stmt.first // per series: connection active, no pending draft
      .mockResolvedValueOnce({ x: 1 }).mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ x: 1 }).mockResolvedValueOnce(null);
    const res = await runRecurringInvoiceGenerator(NOW);
    expect(res.generated).toBe(2);
    expect(coachCanUsePayments).toHaveBeenCalledTimes(1);
    expect(coachCanUsePayments).toHaveBeenCalledWith("c1", expect.anything());
  });

  // ── Orphan-draft resume (send-failure recovery — audit COACH-1) ─────────────

  it("resumes a pending unsent draft instead of cloning a duplicate", async () => {
    stmt.all.mockResolvedValueOnce({ results: [seriesRow()], meta: {}, success: true });
    stmt.first
      .mockResolvedValueOnce({ x: 1 })             // connection active
      .mockResolvedValueOnce({ id: "orphan-1" });  // unsent draft from a prior failed send
    const res = await runRecurringInvoiceGenerator(NOW);

    expect(res).toEqual({ seriesChecked: 1, generated: 0, resumed: 1, failed: 0 });
    expect(dbIssueCoachInvoice).not.toHaveBeenCalled();
    expect(dbSendCoachInvoice).toHaveBeenCalledTimes(1);
    expect(dbSendCoachInvoice).toHaveBeenCalledWith("c1", "orphan-1");

    // The lookup is scoped to the series triple, unsent drafts only, strictly
    // AFTER the issued anchor (bound params, no interpolation).
    expect(stmt.bind).toHaveBeenCalledWith("c1", "u1", "svc1", "2026-06-01T00:00:00.000Z");
    const draftSql = (env.DB_CORE.prepare as jest.Mock).mock.calls
      .map((c) => c[0] as string)
      .find((s) => /status = 'draft'/.test(s));
    expect(draftSql).toMatch(/issued_at IS NULL/);
    expect(draftSql).toMatch(/created_at > \?/);
    expect(draftSql).toMatch(/ORDER BY created_at DESC LIMIT 1/);
  });

  it("a failed send does NOT cause a duplicate clone on the next run — the draft is retried until it sends", async () => {
    // Run 1 (outage continues): the pending draft's send fails → counted
    // failed, and crucially NO new invoice is cloned on top of it.
    stmt.all.mockResolvedValueOnce({ results: [seriesRow()], meta: {}, success: true });
    stmt.first
      .mockResolvedValueOnce({ x: 1 })
      .mockResolvedValueOnce({ id: "orphan-1" });
    dbSendCoachInvoice.mockRejectedValueOnce(new Error("notify outage"));
    const run1 = await runRecurringInvoiceGenerator(NOW);
    expect(run1).toEqual({ seriesChecked: 1, generated: 0, resumed: 0, failed: 1 });
    expect(dbIssueCoachInvoice).not.toHaveBeenCalled();

    // Run 2 (next day, outage over): same draft still pending → send retried
    // and succeeds. Still exactly zero clones.
    stmt.all.mockResolvedValueOnce({ results: [seriesRow()], meta: {}, success: true });
    stmt.first
      .mockResolvedValueOnce({ x: 1 })
      .mockResolvedValueOnce({ id: "orphan-1" });
    const run2 = await runRecurringInvoiceGenerator(NOW + 24 * 60 * 60 * 1000);
    expect(run2).toEqual({ seriesChecked: 1, generated: 0, resumed: 1, failed: 0 });
    expect(dbIssueCoachInvoice).not.toHaveBeenCalled();
    expect(dbSendCoachInvoice).toHaveBeenLastCalledWith("c1", "orphan-1");
  });

  it("counts a resume the mutation refuses (ok:false) as failed, without cloning", async () => {
    stmt.all.mockResolvedValueOnce({ results: [seriesRow()], meta: {}, success: true });
    stmt.first
      .mockResolvedValueOnce({ x: 1 })
      .mockResolvedValueOnce({ id: "orphan-1" });
    dbSendCoachInvoice.mockResolvedValueOnce({ ok: false, code: "invoice_not_draft" });
    const res = await runRecurringInvoiceGenerator(NOW);
    expect(res).toEqual({ seriesChecked: 1, generated: 0, resumed: 0, failed: 1 });
    expect(dbIssueCoachInvoice).not.toHaveBeenCalled();
  });

  // ── Cross-run KV advisory lock (audit WORK-1) ───────────────────────────────

  it("skips the entire run when another run holds the lock", async () => {
    env.KV_CACHE.get.mockResolvedValueOnce("2026-07-01T00:00:00.000Z");
    const res = await runRecurringInvoiceGenerator(NOW);
    expect(res).toEqual({ seriesChecked: 0, generated: 0, resumed: 0, failed: 0, skipped: true });
    // Never queries, never issues — and never steals or releases the other
    // run's lock.
    expect(env.DB_CORE.prepare as jest.Mock).not.toHaveBeenCalled();
    expect(dbIssueCoachInvoice).not.toHaveBeenCalled();
    expect(env.KV_CACHE.put).not.toHaveBeenCalled();
    expect(env.KV_CACHE.delete).not.toHaveBeenCalled();
  });

  it("acquires a TTL'd lock for the run and releases it on completion", async () => {
    stmt.all.mockResolvedValueOnce({ results: [seriesRow()], meta: {}, success: true });
    stmt.first.mockResolvedValueOnce({ x: 1 }); // pending-draft check → default null
    const res = await runRecurringInvoiceGenerator(NOW);
    expect(res.skipped).toBeUndefined();
    expect(env.KV_CACHE.get).toHaveBeenCalledWith(RUN_LOCK_KEY);
    expect(env.KV_CACHE.put).toHaveBeenCalledWith(
      RUN_LOCK_KEY,
      expect.any(String),
      { expirationTtl: RUN_LOCK_TTL_SECONDS },
    );
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(RUN_LOCK_KEY);
  });

  it("releases the lock even when the run throws", async () => {
    stmt.all.mockRejectedValueOnce(new Error("d1 down"));
    await expect(runRecurringInvoiceGenerator(NOW)).rejects.toThrow("d1 down");
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(RUN_LOCK_KEY);
  });

  it("fails OPEN when KV errors during lock acquisition (a cache blip must not stop billing)", async () => {
    env.KV_CACHE.get.mockRejectedValueOnce(new Error("kv down"));
    stmt.all.mockResolvedValueOnce({ results: [seriesRow()], meta: {}, success: true });
    stmt.first.mockResolvedValueOnce({ x: 1 });
    const res = await runRecurringInvoiceGenerator(NOW);
    expect(res).toEqual({ seriesChecked: 1, generated: 1, resumed: 0, failed: 0 });
    // Lock was never acquired, so there is nothing to release.
    expect(env.KV_CACHE.delete).not.toHaveBeenCalled();
  });
});

// ── addInterval — calendar-correct + month-end SAFE (audit #12) ───────────────
describe("addInterval", () => {
  const iso = (ms: number) => new Date(ms).toISOString();

  it("clamps Jan 31 + 1 month to Feb 28 in a non-leap year (not Mar 3)", () => {
    expect(iso(addInterval("2026-01-31T00:00:00.000Z", "month"))).toBe("2026-02-28T00:00:00.000Z");
  });

  it("clamps Jan 31 + 1 month to Feb 29 in a leap year", () => {
    expect(iso(addInterval("2028-01-31T00:00:00.000Z", "month"))).toBe("2028-02-29T00:00:00.000Z");
  });

  it("clamps Mar 31 + 1 month to Apr 30 (30-day target month)", () => {
    expect(iso(addInterval("2026-03-31T00:00:00.000Z", "month"))).toBe("2026-04-30T00:00:00.000Z");
  });

  it("rolls Dec 31 + 1 month across the year boundary to Jan 31", () => {
    expect(iso(addInterval("2026-12-31T00:00:00.000Z", "month"))).toBe("2027-01-31T00:00:00.000Z");
  });

  it("leaves a mid-month day (and the time-of-day) intact", () => {
    expect(iso(addInterval("2026-06-15T09:30:00.000Z", "month"))).toBe("2026-07-15T09:30:00.000Z");
  });

  it("clamps Feb 29 + 1 year to Feb 28 in the following non-leap year", () => {
    expect(iso(addInterval("2028-02-29T00:00:00.000Z", "year"))).toBe("2029-02-28T00:00:00.000Z");
  });

  it("adds a plain year unchanged for a non-month-end anchor", () => {
    expect(iso(addInterval("2026-06-01T00:00:00.000Z", "year"))).toBe("2027-06-01T00:00:00.000Z");
  });
});
