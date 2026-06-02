/**
 * Initial-backfill pagination termination — the off-by-one guard for the
 * workflow's per-page stepping (lib/plaid/sync.syncOnePage).
 */

import { isInitialBackfillDone } from "@/lib/plaid/sync";

describe("isInitialBackfillDone", () => {
  it("continues while more transactions remain", () => {
    // Fetched 500 of 1200 → keep going.
    expect(isInitialBackfillDone(500, 1200, 500)).toBe(false);
  });

  it("stops once the fetched count reaches the reported total", () => {
    expect(isInitialBackfillDone(1200, 1200, 200)).toBe(true);
    expect(isInitialBackfillDone(1201, 1200, 1)).toBe(true);
  });

  it("stops on an empty page even if the total looks higher (defensive)", () => {
    // Plaid occasionally reports a stale total; an empty page means we're done.
    expect(isInitialBackfillDone(800, 1200, 0)).toBe(true);
  });

  it("handles the single-page case", () => {
    expect(isInitialBackfillDone(42, 42, 42)).toBe(true);
  });

  it("handles a zero-transaction account", () => {
    expect(isInitialBackfillDone(0, 0, 0)).toBe(true);
  });
});
