/**
 * Envelope carry-chain math (specs/budget-methods.md §Envelope Sprint 7).
 *
 * The pure core of the lazy roll: carry_in(m+1) = funded(m) + carry_in(m) −
 * netSpend(m), strict semantics (negative carries forward), funded snapshots
 * frozen per month. ensureEnvelopeMonth's D1 plumbing sits on top of this.
 */

import {
  chainCarries,
  monthRange,
  nextMonthStart,
  previousMonthStart,
  type EnvelopeLedgerRow,
} from "@/lib/budget-methods/envelope/setup";

const ENV_A = "00000000-0000-0000-0000-00000000000a";
const ENV_B = "00000000-0000-0000-0000-00000000000b";

function row(envelopeId: string, month: string, fundedCents: number, carryInCents: number): EnvelopeLedgerRow {
  return { envelopeId, month, fundedCents, carryInCents };
}

describe("month math", () => {
  it("previousMonthStart crosses year boundaries", () => {
    expect(previousMonthStart("2026-01-01")).toBe("2025-12-01");
    expect(previousMonthStart("2026-06-01")).toBe("2026-05-01");
  });

  it("nextMonthStart crosses year boundaries", () => {
    expect(nextMonthStart("2025-12-01")).toBe("2026-01-01");
    expect(nextMonthStart("2026-06-01")).toBe("2026-07-01");
  });

  it("monthRange is [from, to) and empty when from >= to", () => {
    expect(monthRange("2026-01-01", "2026-04-01")).toEqual(["2026-01-01", "2026-02-01", "2026-03-01"]);
    expect(monthRange("2026-04-01", "2026-04-01")).toEqual([]);
    expect(monthRange("2026-05-01", "2026-04-01")).toEqual([]);
  });
});

describe("chainCarries", () => {
  it("no anchor → target month seeds at carry 0 with current funding", () => {
    const out = chainCarries({
      envelopes:          [{ id: ENV_A, monthlyFundingCents: 60_000 }],
      anchorMonth:        null,
      anchorRows:         [],
      netByMonthEnvelope: new Map(),
      targetMonth:        "2026-06-01",
    });
    expect(out).toEqual([row(ENV_A, "2026-06-01", 60_000, 0)]);
  });

  it("simple roll: unspent surplus carries forward", () => {
    // May: funded 600, carry 0, spent 550 → June carry_in 50.
    const out = chainCarries({
      envelopes:          [{ id: ENV_A, monthlyFundingCents: 60_000 }],
      anchorMonth:        "2026-05-01",
      anchorRows:         [row(ENV_A, "2026-05-01", 60_000, 0)],
      netByMonthEnvelope: new Map([["2026-05-01:" + ENV_A, 55_000]]),
      targetMonth:        "2026-06-01",
    });
    expect(out).toEqual([row(ENV_A, "2026-06-01", 60_000, 5_000)]);
  });

  it("STRICT semantics: a negative carry rolls forward, never floored", () => {
    // May: funded 600, carry 0, spent 700 → June starts −100 in the hole.
    const out = chainCarries({
      envelopes:          [{ id: ENV_A, monthlyFundingCents: 60_000 }],
      anchorMonth:        "2026-05-01",
      anchorRows:         [row(ENV_A, "2026-05-01", 60_000, 0)],
      netByMonthEnvelope: new Map([["2026-05-01:" + ENV_A, 70_000]]),
      targetMonth:        "2026-06-01",
    });
    expect(out).toEqual([row(ENV_A, "2026-06-01", 60_000, -10_000)]);
  });

  it("refunds net: a net-negative month GROWS the carry", () => {
    // May: funded 600, carry 0, net −100 (refund exceeded spend) → June 700.
    const out = chainCarries({
      envelopes:          [{ id: ENV_A, monthlyFundingCents: 60_000 }],
      anchorMonth:        "2026-05-01",
      anchorRows:         [row(ENV_A, "2026-05-01", 60_000, 0)],
      netByMonthEnvelope: new Map([["2026-05-01:" + ENV_A, -10_000]]),
      targetMonth:        "2026-06-01",
    });
    expect(out).toEqual([row(ENV_A, "2026-06-01", 60_000, 70_000)]);
  });

  it("anchor carry participates: funded + carry_in − net", () => {
    // May: funded 600, carry_in −150 (already in the hole), spent 500
    // → June carry_in = 600 − 150 − 500 = −50.
    const out = chainCarries({
      envelopes:          [{ id: ENV_A, monthlyFundingCents: 60_000 }],
      anchorMonth:        "2026-05-01",
      anchorRows:         [row(ENV_A, "2026-05-01", 60_000, -15_000)],
      netByMonthEnvelope: new Map([["2026-05-01:" + ENV_A, 50_000]]),
      targetMonth:        "2026-06-01",
    });
    expect(out).toEqual([row(ENV_A, "2026-06-01", 60_000, -5_000)]);
  });

  it("multi-month gap: skipped months materialize and chain in order", () => {
    // Anchor Feb (funded 600, carry 100). Spend: Feb 500, Mar 650, Apr 0.
    // Mar carry = 600+100−500 = 200; Apr carry = 600+200−650 = 150;
    // May carry = 600+150−0 = 750. Funding unchanged throughout.
    const out = chainCarries({
      envelopes:   [{ id: ENV_A, monthlyFundingCents: 60_000 }],
      anchorMonth: "2026-02-01",
      anchorRows:  [row(ENV_A, "2026-02-01", 60_000, 10_000)],
      netByMonthEnvelope: new Map([
        ["2026-02-01:" + ENV_A, 50_000],
        ["2026-03-01:" + ENV_A, 65_000],
      ]),
      targetMonth: "2026-05-01",
    });
    expect(out).toEqual([
      row(ENV_A, "2026-03-01", 60_000, 20_000),
      row(ENV_A, "2026-04-01", 60_000, 15_000),
      row(ENV_A, "2026-05-01", 60_000, 75_000),
    ]);
  });

  it("funded snapshot for generated months uses CURRENT funding (anchor row's historical value is preserved only at the anchor)", () => {
    // The anchor row was materialized at 600 but the envelope's funding was
    // since raised to 800: the anchor's own month still computes with its
    // frozen 600 snapshot; every generated month snapshots 800.
    const out = chainCarries({
      envelopes:          [{ id: ENV_A, monthlyFundingCents: 80_000 }],
      anchorMonth:        "2026-04-01",
      anchorRows:         [row(ENV_A, "2026-04-01", 60_000, 0)],
      netByMonthEnvelope: new Map([["2026-04-01:" + ENV_A, 60_000]]),
      targetMonth:        "2026-06-01",
    });
    expect(out).toEqual([
      // May carry: 600 (frozen) + 0 − 600 = 0; May funded snapshots the new 800.
      row(ENV_A, "2026-05-01", 80_000, 0),
      // June carry: 800 + 0 − 0 = 800.
      row(ENV_A, "2026-06-01", 80_000, 80_000),
    ]);
  });

  it("an envelope created after the anchor joins the chain at carry 0", () => {
    const out = chainCarries({
      envelopes: [
        { id: ENV_A, monthlyFundingCents: 60_000 },
        { id: ENV_B, monthlyFundingCents: 20_000 }, // no anchor row
      ],
      anchorMonth:        "2026-05-01",
      anchorRows:         [row(ENV_A, "2026-05-01", 60_000, 0)],
      netByMonthEnvelope: new Map([["2026-05-01:" + ENV_A, 30_000]]),
      targetMonth:        "2026-06-01",
    });
    expect(out).toContainEqual(row(ENV_A, "2026-06-01", 60_000, 30_000));
    expect(out).toContainEqual(row(ENV_B, "2026-06-01", 20_000, 0));
  });

  it("no envelopes → no rows", () => {
    expect(
      chainCarries({
        envelopes: [], anchorMonth: null, anchorRows: [],
        netByMonthEnvelope: new Map(), targetMonth: "2026-06-01",
      }),
    ).toEqual([]);
  });
});
