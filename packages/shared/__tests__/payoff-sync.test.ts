/**
 * Guard: packages/shared/utils/payoff.ts must stay an exact behavioral
 * mirror of lib/interest/payoff.ts (the web app can't import the shared
 * package — same constraint as brand.ts). Compares both implementations
 * across a grid of realistic and edge-case inputs.
 */

import { amortize as sharedAmortize } from "../utils/payoff";
import { amortize as webAmortize } from "../../../lib/interest/payoff";

describe("payoff amortize web ↔ shared sync", () => {
  const balances = [0, -100, 50_00, 1_000_00, 8_500_00, 45_000_00, 320_000_00];
  const aprs     = [0, 350, 525, 700, 1899, 2499, 2999];
  const payments = [0, 25_00, 100_00, 250_00, 1_200_00, 3_000_00];

  it("produces identical results across the input grid", () => {
    for (const b of balances) {
      for (const a of aprs) {
        for (const p of payments) {
          expect(sharedAmortize(b, a, p)).toEqual(webAmortize(b, a, p));
        }
      }
    }
  });

  it("handles non-finite inputs identically", () => {
    expect(sharedAmortize(Number.NaN, 525, 100_00)).toEqual(webAmortize(Number.NaN, 525, 100_00));
    expect(sharedAmortize(1_000_00, Number.POSITIVE_INFINITY, 100_00)).toEqual(
      webAmortize(1_000_00, Number.POSITIVE_INFINITY, 100_00),
    );
  });
});
