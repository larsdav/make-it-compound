/**
 * Billing-provider entry point.
 *
 * Call sites import `getBillingProvider()` from `@/lib/billing` and use the
 * `BillingProvider` interface — never a concrete provider or the Stripe SDK
 * directly. This module is the one place that knows which implementation is
 * active, selected by the `BILLING_PROVIDER` env var (default "stripe").
 *
 * Keeping the resolver here (rather than in `provider.ts`) means the interface
 * module stays free of any concrete-provider import — no cycle.
 */

import type { BillingProvider } from "./provider";
import { StripeBillingProvider } from "./providers/stripe";
import { PaddleBillingProvider } from "./providers/paddle";

export * from "./provider";

let cached: BillingProvider | null = null;

export function getBillingProvider(): BillingProvider {
  if (cached) return cached;
  // Read directly from the env (not the Zod schema) with a "stripe" default so
  // an unset var is always safe; flip to "paddle" once that implementation
  // exists and is configured.
  const id = (process.env.BILLING_PROVIDER ?? "stripe").toLowerCase();
  switch (id) {
    case "stripe":
      cached = new StripeBillingProvider();
      return cached;
    case "paddle":
      // SKELETON / pressure-test only — not production-ready (most methods
      // throw). Selectable so the boundary can be exercised end to end; do
      // NOT point real billing at it. See providers/paddle.ts.
      cached = new PaddleBillingProvider();
      return cached;
    default:
      throw new Error(`Unknown BILLING_PROVIDER: ${id}`);
  }
}

/** Test seam — reset the memoized provider between cases. */
export function __resetBillingProviderForTests(): void {
  cached = null;
}
