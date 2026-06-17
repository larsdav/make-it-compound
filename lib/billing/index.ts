/**
 * Billing-provider entry point.
 *
 * Call sites import `getBillingProvider()` from `@/lib/billing` and use the
 * `BillingProvider` interface — never a concrete provider directly. This module
 * is the one place that knows which implementation is active.
 *
 * Paddle is the SOLE payment provider (Stripe was removed 2026-06-16). The
 * `BillingProvider` interface is retained so a future second processor is a
 * drop-in implementation behind one interface rather than a codebase-wide
 * rewrite. Keeping the resolver here (rather than in `provider.ts`) means the
 * interface module stays free of any concrete-provider import — no cycle.
 */

import type { BillingProvider } from "./provider";
import { PaddleBillingProvider } from "./providers/paddle";

export * from "./provider";

let cached: BillingProvider | null = null;

export function getBillingProvider(): BillingProvider {
  if (cached) return cached;
  // Paddle is the only implementation. `BILLING_PROVIDER` is still honored so a
  // stale "stripe" value fails loudly (Stripe was removed) rather than silently
  // mis-billing; any other value (incl. unset) resolves to Paddle.
  const id = (process.env.BILLING_PROVIDER ?? "paddle").toLowerCase();
  if (id === "stripe") {
    throw new Error(
      "Stripe is no longer a supported billing provider — unset BILLING_PROVIDER or set it to \"paddle\".",
    );
  }
  cached = new PaddleBillingProvider();
  return cached;
}

/** Test seam — reset the memoized provider between cases. */
export function __resetBillingProviderForTests(): void {
  cached = null;
}
