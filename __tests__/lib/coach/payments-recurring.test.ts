/**
 * Tests for lib/coach/payments-recurring.ts — the recurring-retainer invoice
 * generator (v1 track-only). We drive the SERIES query directly and assert:
 *   - a series that's a full interval old generates the next invoice
 *   - a series younger than its interval does NOT generate (idempotency anchor)
 *   - a VOIDED last invoice pauses the chain
 *   - an inactive coach↔client connection is skipped
 *   - month vs year interval math (calendar-correct)
 *
 * `runRecurringInvoiceGenerator(nowMs)` takes an injectable clock, so no fake
 * timers are needed.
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

import { runRecurringInvoiceGenerator } from "@/lib/coach/payments-recurring";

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
  dbIssueCoachInvoice.mockResolvedValue({ ok: true, data: { id: "new-inv" } });
  dbSendCoachInvoice.mockResolvedValue({ ok: true, data: { id: "new-inv" } });
});

describe("runRecurringInvoiceGenerator", () => {
  it("generates the next invoice for a monthly series that's due, carrying memo + pay link", async () => {
    stmt.all.mockResolvedValueOnce({ results: [seriesRow()], meta: {}, success: true });
    stmt.first.mockResolvedValueOnce({ x: 1 }); // connection active

    const res = await runRecurringInvoiceGenerator(NOW);

    expect(res).toEqual({ seriesChecked: 1, generated: 1, failed: 0 });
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
    // Never even checks the connection — bailed on the interval gate.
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

  it("counts a failed issue without generating, and continues", async () => {
    stmt.all.mockResolvedValueOnce({
      results: [seriesRow(), seriesRow({ client_user_id: "u2" })],
      meta: {}, success: true,
    });
    stmt.first.mockResolvedValue({ x: 1 }); // both connections active
    dbIssueCoachInvoice
      .mockResolvedValueOnce({ ok: false, code: "not_connected_client" }) // first fails
      .mockResolvedValueOnce({ ok: true, data: { id: "inv-2" } });        // second ok
    const res = await runRecurringInvoiceGenerator(NOW);
    expect(res).toEqual({ seriesChecked: 2, generated: 1, failed: 1 });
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
});
