/**
 * Tests for lib/mutations/coach-payments.ts — the shared write path behind the
 * coach-payments Server Actions and REST mirrors (v1 track-only).
 *
 * Covers the behaviour that doesn't need the full server-action stack:
 *   - recurring/interval validation guard (both directions) → invalid_recurring
 *   - invoice issue: connection gate, amount snapshot, archived-service reject
 *   - mark-paid / void terminal-state guards + idempotency
 *   - read-time `overdue` derivation
 *   - the coach-owned/client-referenced scoping (queries carry coach_id)
 *   - side effects (audit + analytics + notify + email) fire on send/issue/paid
 *
 * D1 is the shared `_stmt` mock — sequential queries are sequenced with
 * mockResolvedValueOnce in call order.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const auditAction         = jest.fn().mockResolvedValue(undefined);
const track               = jest.fn();
const notify              = jest.fn().mockResolvedValue("notif-id");
const sendCoachInvoiceEmail = jest.fn().mockResolvedValue(undefined);

jest.mock("@/lib/audit", () => ({ auditAction: (...a: unknown[]) => auditAction(...a) }));
jest.mock("@/lib/analytics/track", () => ({ track: (...a: unknown[]) => track(...a) }));
jest.mock("@/lib/notifications", () => ({ notify: (...a: unknown[]) => notify(...a) }));
jest.mock("@/lib/email", () => ({ sendCoachInvoiceEmail: (...a: unknown[]) => sendCoachInvoiceEmail(...a) }));

import {
  dbSaveCoachService,
  dbIssueCoachInvoice,
  dbMarkInvoicePaid,
  dbVoidCoachInvoice,
  dbSendCoachInvoice,
  dbListCoachInvoices,
  dbListClientInvoices,
} from "@/lib/mutations/coach-payments";
import { COACH_PAYMENT_ERROR_CODES } from "@/lib/api/errors";

const stmt = env.DB_CORE._stmt;

/** A full invoice row as the DB would return it (snake_case). */
function invoiceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "inv1",
    coach_id: "c1",
    client_user_id: "u1",
    service_id: null,
    status: "draft",
    amount_cents: 5000,
    currency: "USD",
    memo: null,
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

// ── dbSaveCoachService — recurring/interval validation ───────────────────────

describe("dbSaveCoachService — recurring/interval guard", () => {
  it("rejects a recurring service with no interval (invalid_recurring), no DB write", async () => {
    const res = await dbSaveCoachService({
      coachId: "c1", name: "Retainer", kind: "recurring", amountCents: 5000,
      recurringInterval: null,
    });
    expect(res).toEqual({ ok: false, code: COACH_PAYMENT_ERROR_CODES.invalidRecurring });
    expect(stmt.run).not.toHaveBeenCalled();
  });

  it("rejects a one-off service that carries an interval", async () => {
    const res = await dbSaveCoachService({
      coachId: "c1", name: "One time", kind: "one_off", amountCents: 5000,
      recurringInterval: "month",
    });
    expect(res).toEqual({ ok: false, code: COACH_PAYMENT_ERROR_CODES.invalidRecurring });
    expect(stmt.run).not.toHaveBeenCalled();
  });

  it("creates a valid recurring service and returns the mapped row", async () => {
    // INSERT run(), then the reload first().
    stmt.first.mockResolvedValueOnce({
      id: "svc1", name: "Retainer", description: null, kind: "recurring",
      amount_cents: 5000, currency: "USD", recurring_interval: "month",
      archived_at: null, created_at: "2026-06-01T00:00:00.000Z",
    });
    const res = await dbSaveCoachService({
      coachId: "c1", name: "Retainer", kind: "recurring", amountCents: 5000,
      recurringInterval: "month",
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.kind).toBe("recurring");
      expect(res.data.recurringInterval).toBe("month");
      expect(res.data.amountCents).toBe(5000);
    }
    expect(auditAction).toHaveBeenCalledWith(expect.objectContaining({ action: "coach.service_saved" }));
  });

  it("scopes an update by coach_id (can't touch another coach's service)", async () => {
    stmt.first.mockResolvedValueOnce({
      id: "svc1", name: "X", description: null, kind: "one_off",
      amount_cents: 100, currency: "USD", recurring_interval: null,
      archived_at: null, created_at: "2026-06-01T00:00:00.000Z",
    });
    await dbSaveCoachService({ id: "svc1", coachId: "c1", name: "X", kind: "one_off", amountCents: 100 });
    const prepareCalls = (env.DB_CORE.prepare as jest.Mock).mock.calls.map((c) => c[0] as string);
    const updateSql = prepareCalls.find((s) => s.includes("UPDATE coach_services"));
    expect(updateSql).toMatch(/WHERE id = \? AND coach_id = \?/);
  });
});

// ── dbIssueCoachInvoice ──────────────────────────────────────────────────────

describe("dbIssueCoachInvoice", () => {
  it("rejects when there's no active connection (not_connected_client)", async () => {
    stmt.first.mockResolvedValueOnce(null); // connection lookup misses
    const res = await dbIssueCoachInvoice({ coachId: "c1", clientUserId: "u1", amountCents: 5000 });
    expect(res).toEqual({ ok: false, code: COACH_PAYMENT_ERROR_CODES.notConnectedClient });
    expect(stmt.run).not.toHaveBeenCalled();
  });

  it("snapshots the amount from the service and inserts a draft", async () => {
    stmt.first
      .mockResolvedValueOnce({ id: "conn1" })                                   // connection OK
      .mockResolvedValueOnce({ amount_cents: 12000, currency: "USD", archived_at: null }) // service
      .mockResolvedValueOnce(invoiceRow({ service_id: "svc1", amount_cents: 12000, status: "draft" })); // reload
    const res = await dbIssueCoachInvoice({ coachId: "c1", clientUserId: "u1", serviceId: "svc1" });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data.amountCents).toBe(12000);
    // The INSERT binds the snapshotted amount (12000), not a service reference.
    const insertCall = stmt.bind.mock.calls.find((c) => (c as unknown[]).includes(12000));
    expect(insertCall).toBeDefined();
    expect(track).toHaveBeenCalledWith(env, "coach_invoice_issued", expect.objectContaining({ value: 12000 }));
  });

  it("rejects issuing from an archived service (service_archived)", async () => {
    stmt.first
      .mockResolvedValueOnce({ id: "conn1" })
      .mockResolvedValueOnce({ amount_cents: 12000, currency: "USD", archived_at: "2026-05-01T00:00:00.000Z" });
    const res = await dbIssueCoachInvoice({ coachId: "c1", clientUserId: "u1", serviceId: "svc1" });
    expect(res).toEqual({ ok: false, code: COACH_PAYMENT_ERROR_CODES.serviceArchived });
    expect(stmt.run).not.toHaveBeenCalled();
  });

  it("rejects when no service and no amount are given (invalid_recurring guard)", async () => {
    stmt.first.mockResolvedValueOnce({ id: "conn1" });
    const res = await dbIssueCoachInvoice({ coachId: "c1", clientUserId: "u1" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe(COACH_PAYMENT_ERROR_CODES.invalidRecurring);
  });
});

// ── dbMarkInvoicePaid ────────────────────────────────────────────────────────

describe("dbMarkInvoicePaid", () => {
  it("marks a sent invoice paid + audits + tracks", async () => {
    stmt.first
      .mockResolvedValueOnce(invoiceRow({ status: "sent" }))    // existing
      .mockResolvedValueOnce(invoiceRow({ status: "paid", paid_at: "2026-06-02T00:00:00.000Z" })); // reload
    const res = await dbMarkInvoicePaid("c1", "inv1");
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data.status).toBe("paid");
    expect(auditAction).toHaveBeenCalledWith(expect.objectContaining({ action: "coach.invoice_paid" }));
    expect(track).toHaveBeenCalledWith(env, "coach_invoice_paid", expect.any(Object));
  });

  it("is idempotent on an already-paid invoice (no second UPDATE)", async () => {
    stmt.first.mockResolvedValueOnce(invoiceRow({ status: "paid" }));
    const res = await dbMarkInvoicePaid("c1", "inv1");
    expect(res.ok).toBe(true);
    expect(stmt.run).not.toHaveBeenCalled();
  });

  it("refuses to mark a void invoice paid (already_paid)", async () => {
    stmt.first.mockResolvedValueOnce(invoiceRow({ status: "void" }));
    const res = await dbMarkInvoicePaid("c1", "inv1");
    expect(res).toEqual({ ok: false, code: COACH_PAYMENT_ERROR_CODES.alreadyPaid });
  });

  it("404s when the invoice isn't the coach's (invoice_not_found)", async () => {
    stmt.first.mockResolvedValueOnce(null);
    const res = await dbMarkInvoicePaid("c1", "nope");
    expect(res).toEqual({ ok: false, code: COACH_PAYMENT_ERROR_CODES.invoiceNotFound });
  });
});

// ── dbVoidCoachInvoice ───────────────────────────────────────────────────────

describe("dbVoidCoachInvoice", () => {
  it("voids a draft invoice", async () => {
    stmt.first
      .mockResolvedValueOnce(invoiceRow({ status: "draft" }))
      .mockResolvedValueOnce(invoiceRow({ status: "void" }));
    const res = await dbVoidCoachInvoice("c1", "inv1");
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data.status).toBe("void");
    expect(auditAction).toHaveBeenCalledWith(expect.objectContaining({ action: "coach.invoice_voided" }));
  });

  it("refuses to void a paid invoice (already_paid)", async () => {
    stmt.first.mockResolvedValueOnce(invoiceRow({ status: "paid" }));
    const res = await dbVoidCoachInvoice("c1", "inv1");
    expect(res).toEqual({ ok: false, code: COACH_PAYMENT_ERROR_CODES.alreadyPaid });
    expect(stmt.run).not.toHaveBeenCalled();
  });

  it("is idempotent on an already-void invoice", async () => {
    stmt.first.mockResolvedValueOnce(invoiceRow({ status: "void" }));
    const res = await dbVoidCoachInvoice("c1", "inv1");
    expect(res.ok).toBe(true);
    expect(stmt.run).not.toHaveBeenCalled();
  });
});

// ── dbSendCoachInvoice — status guard + side effects ─────────────────────────

describe("dbSendCoachInvoice", () => {
  it("draft → sent, emails the client, and notifies", async () => {
    stmt.first
      .mockResolvedValueOnce(invoiceRow({ status: "draft" }))                          // existing
      .mockResolvedValueOnce(invoiceRow({ status: "sent", issued_at: "2026-06-01T00:00:00.000Z" })) // reload w/ names
      .mockResolvedValueOnce({ email: "sam@example.com" });                            // client email lookup
    const res = await dbSendCoachInvoice("c1", "inv1");
    expect(res.ok).toBe(true);
    expect(sendCoachInvoiceEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "sam@example.com" }));
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      userId: "u1", type: "coach_invoice", actionUrl: "/app/settings/billing",
    }));
  });

  it("refuses to send a paid invoice (invoice_not_draft)", async () => {
    stmt.first.mockResolvedValueOnce(invoiceRow({ status: "paid" }));
    const res = await dbSendCoachInvoice("c1", "inv1");
    expect(res).toEqual({ ok: false, code: COACH_PAYMENT_ERROR_CODES.invoiceNotDraft });
    expect(sendCoachInvoiceEmail).not.toHaveBeenCalled();
  });

  it("404s an unknown invoice", async () => {
    stmt.first.mockResolvedValueOnce(null);
    const res = await dbSendCoachInvoice("c1", "nope");
    expect(res).toEqual({ ok: false, code: COACH_PAYMENT_ERROR_CODES.invoiceNotFound });
  });
});

// ── read-time `overdue` derivation (design §6 — no cron, nothing stored) ──────

describe("dbListCoachInvoices — read-time overdue derivation", () => {
  it("derives overdue for a SENT invoice past its due_at", async () => {
    stmt.all.mockResolvedValueOnce({
      results: [invoiceRow({ status: "sent", due_at: "2020-01-01T00:00:00.000Z" })],
      meta: {}, success: true,
    });
    const rows = await dbListCoachInvoices("c1");
    expect(rows[0]?.status).toBe("overdue");
  });

  it("leaves a SENT invoice with a FUTURE due_at as sent", async () => {
    stmt.all.mockResolvedValueOnce({
      results: [invoiceRow({ status: "sent", due_at: "2999-01-01T00:00:00.000Z" })],
      meta: {}, success: true,
    });
    const rows = await dbListCoachInvoices("c1");
    expect(rows[0]?.status).toBe("sent");
  });

  it("never re-derives a PAID invoice as overdue even with a past due_at", async () => {
    stmt.all.mockResolvedValueOnce({
      results: [invoiceRow({ status: "paid", due_at: "2020-01-01T00:00:00.000Z" })],
      meta: {}, success: true,
    });
    const rows = await dbListCoachInvoices("c1");
    expect(rows[0]?.status).toBe("paid");
  });

  it("scopes to one client when clientUserId is passed", async () => {
    stmt.all.mockResolvedValueOnce({ results: [], meta: {}, success: true });
    await dbListCoachInvoices("c1", "u1");
    const sql = (env.DB_CORE.prepare as jest.Mock).mock.calls.at(-1)?.[0] as string;
    expect(sql).toMatch(/i\.client_user_id = \?/);
    expect(stmt.bind).toHaveBeenCalledWith("c1", "u1");
  });
});

// ── overdue by INSTANT, not lexical string, for offset due dates (audit #29) ──
// issueCoachInvoiceSchema permits `datetime({ offset: true })` and the value is
// stored verbatim, so a numeric-offset due_at must be compared chronologically.
describe("read-time overdue — non-Z offset due dates", () => {
  afterEach(() => jest.useRealTimers());

  it("flags a numeric-offset due_at that is chronologically past due (lexical compare would miss it)", async () => {
    // now = 14:00Z. due = 18:00+05:00 = 13:00Z → an hour overdue. The old
    // lexical compare read '…T18:00:00+05:00' > '…T14:00:00.000Z' → NOT overdue.
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-07-07T14:00:00.000Z"));
    stmt.all.mockResolvedValueOnce({
      results: [invoiceRow({ status: "sent", due_at: "2026-07-07T18:00:00+05:00" })],
      meta: {}, success: true,
    });
    const rows = await dbListCoachInvoices("c1");
    expect(rows[0]?.status).toBe("overdue");
  });

  it("does NOT flag a numeric-offset due_at still in the future (lexical compare would over-flag it)", async () => {
    // now = 14:00Z. due = 13:00-05:00 = 18:00Z → 4h away. The old lexical
    // compare read '…T13:00:00-05:00' < '…T14:00:00.000Z' → wrongly overdue.
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-07-07T14:00:00.000Z"));
    stmt.all.mockResolvedValueOnce({
      results: [invoiceRow({ status: "sent", due_at: "2026-07-07T13:00:00-05:00" })],
      meta: {}, success: true,
    });
    const rows = await dbListCoachInvoices("c1");
    expect(rows[0]?.status).toBe("sent");
  });
});

// ── dbListClientInvoices — client projection hides drafts + voids (audit #30) ─
describe("dbListClientInvoices — client projection", () => {
  it("filters draft + void out of the query, scoped to the client", async () => {
    stmt.all.mockResolvedValueOnce({ results: [], meta: {}, success: true });
    await dbListClientInvoices("u1");
    const sql = (env.DB_CORE.prepare as jest.Mock).mock.calls.at(-1)?.[0] as string;
    expect(sql).toMatch(/i\.client_user_id = \?/);
    expect(sql).toMatch(/i\.status NOT IN \('draft',\s*'void'\)/);
    expect(stmt.bind).toHaveBeenCalledWith("u1");
  });

  it("maps the client-visible rows through toInvoice (sent → overdue derivation intact)", async () => {
    stmt.all.mockResolvedValueOnce({
      results: [
        invoiceRow({ id: "i-sent", status: "sent", due_at: "2020-01-01T00:00:00.000Z" }),
        invoiceRow({ id: "i-paid", status: "paid" }),
      ],
      meta: {}, success: true,
    });
    const rows = await dbListClientInvoices("u1");
    expect(rows.map((r) => r.status)).toEqual(["overdue", "paid"]);
  });

  it("with no statuses arg: binds only the client id (dashboard/banner full-history callers keep default behavior)", async () => {
    stmt.all.mockResolvedValueOnce({ results: [], meta: {}, success: true });
    await dbListClientInvoices("u1");
    const sql = (env.DB_CORE.prepare as jest.Mock).mock.calls.at(-1)?.[0] as string;
    expect(sql).not.toMatch(/i\.status IN \(/);
    expect(stmt.bind).toHaveBeenCalledWith("u1");
  });

  it("with statuses: adds a status IN (...) filter on top of the draft/void exclusion and binds the values", async () => {
    stmt.all.mockResolvedValueOnce({ results: [], meta: {}, success: true });
    await dbListClientInvoices("u1", ["sent", "overdue"]);
    const sql = (env.DB_CORE.prepare as jest.Mock).mock.calls.at(-1)?.[0] as string;
    expect(sql).toMatch(/i\.status NOT IN \('draft',\s*'void'\)/);
    expect(sql).toMatch(/i\.status IN \(\?,\?\)/);
    expect(stmt.bind).toHaveBeenCalledWith("u1", "sent", "overdue");
  });

  it("statuses=['sent','overdue'] narrows to stored 'sent' rows only ('overdue' is never stored — derived at read time)", async () => {
    // A 'sent' row past its due_at (derives to 'overdue' on the way out) plus
    // a 'paid' row the caller did NOT ask for. The fake DB below honors the
    // SQL's status filter for real, proving the OutstandingInvoiceBanner's
    // narrower fetch still surfaces an overdue bill.
    const rows = [
      invoiceRow({ id: "i-sent", status: "sent", due_at: "2020-01-01T00:00:00.000Z" }),
      invoiceRow({ id: "i-paid", status: "paid" }),
    ];
    stmt.all.mockImplementationOnce(async () => {
      const boundStatuses = (stmt.bind as jest.Mock).mock.calls.at(-1)?.slice(1) as string[];
      return { results: rows.filter((r) => boundStatuses.includes(r.status as string)), meta: {}, success: true };
    });
    const out = await dbListClientInvoices("u1", ["sent", "overdue"]);
    expect(out.map((r) => r.id)).toEqual(["i-sent"]);
    expect(out[0]?.status).toBe("overdue");
  });
});
