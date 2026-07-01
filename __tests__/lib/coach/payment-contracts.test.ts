/**
 * Contract tests for the coach-payments error + request surface — the parts of
 * the mobile contract that must never silently drift:
 *   - every COACH_PAYMENT_ERROR_CODES member has a status + copy mapping
 *   - the request schemas enforce the recurring/interval + service-or-amount
 *     refinements (these back both the REST routes and the Server Actions)
 */

import { COACH_PAYMENT_ERROR_CODES } from "@/lib/api/errors";
import {
  COACH_PAYMENT_ERROR_STATUS,
  COACH_PAYMENT_ERROR_COPY,
} from "@/lib/coach/payment-errors";
import {
  saveCoachServiceSchema,
  issueCoachInvoiceSchema,
} from "@/lib/coach/payment-schemas";

describe("COACH_PAYMENT_ERROR maps — completeness", () => {
  const codes = Object.values(COACH_PAYMENT_ERROR_CODES);

  it("every code has an HTTP status", () => {
    for (const code of codes) {
      expect(COACH_PAYMENT_ERROR_STATUS[code]).toEqual(expect.any(Number));
    }
  });

  it("every code has non-empty user-facing copy (never a slug)", () => {
    for (const code of codes) {
      const copy = COACH_PAYMENT_ERROR_COPY[code];
      expect(typeof copy).toBe("string");
      expect(copy.length).toBeGreaterThan(10);
      expect(copy).not.toContain("_"); // not a raw code slug
    }
  });

  it("uses sensible statuses for the key codes", () => {
    expect(COACH_PAYMENT_ERROR_STATUS[COACH_PAYMENT_ERROR_CODES.notConnectedClient]).toBe(400);
    expect(COACH_PAYMENT_ERROR_STATUS[COACH_PAYMENT_ERROR_CODES.invoiceNotFound]).toBe(404);
    expect(COACH_PAYMENT_ERROR_STATUS[COACH_PAYMENT_ERROR_CODES.alreadyPaid]).toBe(409);
    expect(COACH_PAYMENT_ERROR_STATUS[COACH_PAYMENT_ERROR_CODES.invoiceNotDraft]).toBe(409);
  });
});

describe("saveCoachServiceSchema", () => {
  it("accepts a valid recurring service", () => {
    const r = saveCoachServiceSchema.safeParse({
      name: "Retainer", kind: "recurring", amountCents: 5000, recurringInterval: "month",
    });
    expect(r.success).toBe(true);
  });

  it("rejects a recurring service with no interval", () => {
    const r = saveCoachServiceSchema.safeParse({
      name: "Retainer", kind: "recurring", amountCents: 5000,
    });
    expect(r.success).toBe(false);
  });

  it("rejects a one-off service that carries an interval", () => {
    const r = saveCoachServiceSchema.safeParse({
      name: "One time", kind: "one_off", amountCents: 5000, recurringInterval: "month",
    });
    expect(r.success).toBe(false);
  });

  it("rejects an empty name and a negative amount", () => {
    expect(saveCoachServiceSchema.safeParse({ name: "", kind: "one_off", amountCents: 100 }).success).toBe(false);
    expect(saveCoachServiceSchema.safeParse({ name: "X", kind: "one_off", amountCents: -1 }).success).toBe(false);
  });

  it("upper-cases a 3-letter currency", () => {
    const r = saveCoachServiceSchema.safeParse({
      name: "X", kind: "one_off", amountCents: 100, currency: "usd",
    });
    expect(r.success && r.data.currency).toBe("USD");
  });
});

describe("issueCoachInvoiceSchema", () => {
  const clientUserId = "00000000-0000-4000-8000-000000000000";

  it("accepts a service-only issue", () => {
    const r = issueCoachInvoiceSchema.safeParse({
      clientUserId, serviceId: "00000000-0000-4000-8000-000000000001",
    });
    expect(r.success).toBe(true);
  });

  it("accepts an amount-only issue", () => {
    const r = issueCoachInvoiceSchema.safeParse({ clientUserId, amountCents: 5000 });
    expect(r.success).toBe(true);
  });

  it("rejects an issue with neither service nor amount", () => {
    const r = issueCoachInvoiceSchema.safeParse({ clientUserId });
    expect(r.success).toBe(false);
  });

  it("rejects a bad client id and a malformed pay link", () => {
    expect(issueCoachInvoiceSchema.safeParse({ clientUserId: "not-a-uuid", amountCents: 100 }).success).toBe(false);
    expect(issueCoachInvoiceSchema.safeParse({ clientUserId, amountCents: 100, payLinkUrl: "not a url" }).success).toBe(false);
  });
});
