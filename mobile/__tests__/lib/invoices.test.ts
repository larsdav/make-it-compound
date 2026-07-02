/**
 * lib/invoices — the coach-invoice banner selection math (mirrors the web's
 * components/app/OutstandingInvoiceBanner.tsx): only sent/overdue count as
 * outstanding, the pay link deep-links ONLY for a single outstanding invoice,
 * and totals are summed per currency.
 */

import { describe, expect, it } from "vitest";
import type { CoachInvoice } from "@compound/shared";

import { isPayableInvoice, summarizeOutstandingInvoices } from "../../lib/invoices";

function invoice(overrides: Partial<CoachInvoice> = {}): CoachInvoice {
  return {
    id: "inv_1",
    coachId: "coach_1",
    clientUserId: "user_1",
    serviceId: null,
    status: "sent",
    amountCents: 15000,
    currency: "USD",
    memo: null,
    payLinkUrl: null,
    dueAt: null,
    issuedAt: "2026-07-01T00:00:00Z",
    paidAt: null,
    coachName: "Coach Kim",
    createdAt: "2026-07-01T00:00:00Z",
    ...overrides,
  };
}

describe("isPayableInvoice", () => {
  it("treats exactly sent and overdue as payable", () => {
    expect(isPayableInvoice({ status: "sent" })).toBe(true);
    expect(isPayableInvoice({ status: "overdue" })).toBe(true);
    for (const status of ["draft", "paid", "void", "refunded"] as const) {
      expect(isPayableInvoice({ status })).toBe(false);
    }
  });
});

describe("summarizeOutstandingInvoices", () => {
  it("returns null when nothing is outstanding (banner renders nothing)", () => {
    expect(summarizeOutstandingInvoices([])).toBeNull();
    expect(
      summarizeOutstandingInvoices([
        invoice({ status: "paid" }),
        invoice({ id: "inv_2", status: "void" }),
        invoice({ id: "inv_3", status: "draft" }),
        invoice({ id: "inv_4", status: "refunded" }),
      ]),
    ).toBeNull();
  });

  it("summarizes a single outstanding invoice with its pay link", () => {
    const s = summarizeOutstandingInvoices([
      invoice({ payLinkUrl: "https://pay.example.com/kim", memo: "July retainer" }),
      invoice({ id: "inv_2", status: "paid" }), // settled — ignored
    ]);
    expect(s).not.toBeNull();
    expect(s!.outstanding).toHaveLength(1);
    expect(s!.single?.id).toBe("inv_1");
    expect(s!.payLinkUrl).toBe("https://pay.example.com/kim");
    expect(s!.coachName).toBe("Coach Kim");
    expect(s!.anyOverdue).toBe(false);
    expect(s!.totalLabel).toBe("$150.00");
  });

  it("never deep-links a pay link when MULTIPLE invoices are outstanding", () => {
    const s = summarizeOutstandingInvoices([
      invoice({ payLinkUrl: "https://pay.example.com/a" }),
      invoice({ id: "inv_2", payLinkUrl: "https://pay.example.com/b" }),
    ]);
    expect(s!.single).toBeNull();
    expect(s!.payLinkUrl).toBeNull(); // route to the list screen instead
    expect(s!.outstanding).toHaveLength(2);
  });

  it("flags overdue when ANY outstanding invoice is overdue", () => {
    const s = summarizeOutstandingInvoices([
      invoice(),
      invoice({ id: "inv_2", status: "overdue" }),
    ]);
    expect(s!.anyOverdue).toBe(true);
  });

  it("sums the outstanding total per currency", () => {
    const s = summarizeOutstandingInvoices([
      invoice({ amountCents: 10000 }),
      invoice({ id: "inv_2", amountCents: 5000 }),
      invoice({ id: "inv_3", amountCents: 4000, currency: "EUR" }),
    ]);
    expect(s!.totalLabel).toBe("$150.00 + €40.00");
  });

  it('falls back to "your coach" when the display name is unknown', () => {
    const s = summarizeOutstandingInvoices([invoice({ coachName: null })]);
    expect(s!.coachName).toBe("your coach");
  });
});
