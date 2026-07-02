/**
 * NOTIF-3 regression tests — dbSendCoachInvoice's `coach_invoice` notification
 * must carry a per-invoice deterministic `dedupeId` (`coach_invoice:<id>`).
 *
 * Without it, notify() falls back to unread-duplicate mode (skip when ANY
 * unread `coach_invoice` row exists), which silently suppressed a new cycle's
 * DISTINCT recurring invoice while last cycle's notification sat unread. With
 * the deterministic id, dedup is per-invoice (once-ever, INSERT OR IGNORE in
 * lib/notifications.ts), so each cycle notifies and a manual resend re-fires
 * only the email — never a duplicate bell/push.
 *
 * The dedupe MECHANICS live in notify() (deterministic-id mode); these tests
 * pin the CALLER contract: the key is passed, and it is the invoice id.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const auditAction           = jest.fn().mockResolvedValue(undefined);
const track                 = jest.fn();
const notify                = jest.fn().mockResolvedValue("notif-id");
const sendCoachInvoiceEmail = jest.fn().mockResolvedValue(undefined);

jest.mock("@/lib/audit", () => ({ auditAction: (...a: unknown[]) => auditAction(...a) }));
jest.mock("@/lib/analytics/track", () => ({ track: (...a: unknown[]) => track(...a) }));
jest.mock("@/lib/notifications", () => ({ notify: (...a: unknown[]) => notify(...a) }));
jest.mock("@/lib/email", () => ({ sendCoachInvoiceEmail: (...a: unknown[]) => sendCoachInvoiceEmail(...a) }));

import { dbSendCoachInvoice } from "@/lib/mutations/coach-payments";

const stmt = env.DB_CORE._stmt;

/** A full invoice row as the DB would return it (snake_case). */
function invoiceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "inv1",
    coach_id: "c1",
    client_user_id: "u1",
    service_id: "svc1",
    status: "draft",
    amount_cents: 5000,
    currency: "USD",
    memo: "Monthly retainer",
    pay_link_url: null,
    due_at: null,
    issued_at: null,
    paid_at: null,
    created_at: "2026-06-01T00:00:00.000Z",
    coach_name: "Coach Pat",
    client_name: "Sam Client",
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  stmt.first.mockResolvedValue(null);
  stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

describe("dbSendCoachInvoice — per-invoice notification dedupeId (NOTIF-3)", () => {
  it("keys the notification to THIS invoice so a new cycle isn't suppressed by an unread prior one", async () => {
    stmt.first
      .mockResolvedValueOnce(invoiceRow({ status: "draft" }))                                        // existing
      .mockResolvedValueOnce(invoiceRow({ status: "sent", issued_at: "2026-06-01T00:00:00.000Z" })) // reload w/ names
      .mockResolvedValueOnce({ email: "sam@example.com" });                                          // client email lookup

    const res = await dbSendCoachInvoice("c1", "inv1");

    expect(res.ok).toBe(true);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      userId:   "u1",
      type:     "coach_invoice",
      dedupeId: "coach_invoice:inv1",
    }));
  });

  it("passes the SAME per-invoice dedupeId on a resend (once-ever dedup downstream, email still re-fires)", async () => {
    const sent = invoiceRow({ status: "sent", issued_at: "2026-06-01T00:00:00.000Z" });
    stmt.first
      .mockResolvedValueOnce(sent)                          // existing (already sent — no re-stamp)
      .mockResolvedValueOnce(sent)                          // reload w/ names
      .mockResolvedValueOnce({ email: "sam@example.com" }); // client email lookup

    const res = await dbSendCoachInvoice("c1", "inv1");

    expect(res.ok).toBe(true);
    expect(stmt.run).not.toHaveBeenCalled(); // resend never re-stamps issued_at
    expect(sendCoachInvoiceEmail).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      dedupeId: "coach_invoice:inv1",
    }));
  });

  it("derives the dedupeId from the invoice id — distinct invoices get distinct keys", async () => {
    stmt.first
      .mockResolvedValueOnce(invoiceRow({ id: "inv-july", status: "draft" }))
      .mockResolvedValueOnce(invoiceRow({ id: "inv-july", status: "sent", issued_at: "2026-07-01T00:00:00.000Z" }))
      .mockResolvedValueOnce({ email: "sam@example.com" });

    await dbSendCoachInvoice("c1", "inv-july");

    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      dedupeId: "coach_invoice:inv-july",
    }));
  });
});
