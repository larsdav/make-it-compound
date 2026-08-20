/**
 * Pre-tax half of the "Toward Your Future" card — proratePretaxForWindow.
 *
 * The declared 401(k)/match/HSA buckets are MONTHLY figures; the transfer sums
 * they get added to are month-TO-DATE. Adding them raw would overstate the card
 * every day but the last of the month — the same numerator/denominator basis
 * mismatch that inflated a household's savings rate 21% → 28% (see
 * lib/savings/earmarked). These pin the shared basis.
 */

import { proratePretaxForWindow } from "@/lib/wealth-building";

/** $373/mo total: $300 deferral + $73 HSA, plus a $150 employer match. */
const PRETAX = { four01kCents: 30_000, hsaCents: 7_300, matchCents: 15_000 };

const on = (iso: string) => new Date(`${iso}T00:00:00Z`);

test("month-to-date window prorates by elapsed days, not the full monthly figure", () => {
  // Aug 20 of a 31-day month → 20/31 of each bucket.
  const r = proratePretaxForWindow(PRETAX, 1, on("2026-08-20"));

  expect(r.ownCents).toBe(Math.round(37_300 * (20 / 31)));   // 24_065
  expect(r.matchCents).toBe(Math.round(15_000 * (20 / 31))); // 9_677
  expect(r.totalCents).toBe(r.ownCents + r.matchCents);
  // The bug this guards: the raw monthly total on the 20th.
  expect(r.totalCents).toBeLessThan(52_300);
});

test("the last day of the month prorates to the full declared amount", () => {
  const r = proratePretaxForWindow(PRETAX, 1, on("2026-08-31"));

  expect(r.ownCents).toBe(37_300);
  expect(r.matchCents).toBe(15_000);
  expect(r.totalCents).toBe(52_300);
});

test("the 1st counts as one elapsed day, never zero", () => {
  // A pre-tax-only saver's card must not blink out of existence at the month
  // roll — combinedCents <= 0 hides it.
  const r = proratePretaxForWindow(PRETAX, 1, on("2026-08-01"));

  expect(r.totalCents).toBeGreaterThan(0);
  expect(r.ownCents).toBe(Math.round(37_300 / 31));
});

test("February's shorter month scales faster than August's", () => {
  const feb = proratePretaxForWindow(PRETAX, 1, on("2026-02-20"));
  const aug = proratePretaxForWindow(PRETAX, 1, on("2026-08-20"));

  // Same day-of-month, fewer days in the month → a larger fraction elapsed.
  expect(feb.totalCents).toBeGreaterThan(aug.totalCents);
  expect(feb.ownCents).toBe(Math.round(37_300 * (20 / 28)));
});

test("a multi-month window counts the whole prior months plus the current fraction", () => {
  // monthsBack=3 covers two WHOLE months + August to date.
  const r = proratePretaxForWindow(PRETAX, 3, on("2026-08-20"));

  expect(r.ownCents).toBe(Math.round(37_300 * (2 + 20 / 31)));
  expect(r.matchCents).toBe(Math.round(15_000 * (2 + 20 / 31)));
});

test("employer match stays separate from the user's own contributions", () => {
  // The card labels these on distinct rows: match counts toward the future but
  // is not the user's discipline, so it must never be folded into `ownCents`.
  const r = proratePretaxForWindow(PRETAX, 1, on("2026-08-31"));

  expect(r.ownCents).toBe(37_300);
  expect(r.ownCents).not.toBe(r.totalCents);
});

test("all-zero buckets prorate to zero (card stays hidden)", () => {
  const r = proratePretaxForWindow({ four01kCents: 0, hsaCents: 0, matchCents: 0 }, 1, on("2026-08-20"));

  expect(r).toEqual({ ownCents: 0, matchCents: 0, totalCents: 0 });
});
