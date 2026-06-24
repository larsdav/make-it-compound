/**
 * Home-value provider entry point.
 *
 * Call sites import `getHomeValueProvider()` and use the `HomeValueProvider`
 * interface — never a concrete provider directly. This module is the one place
 * that knows which implementation is active. (Mirrors lib/billing.)
 *
 * RentCast is the only implementation today. `HOME_VALUE_PROVIDER` is honored so
 * the source can be switched (or a stale/unsupported value fails loudly rather
 * than silently mis-valuing); unset resolves to RentCast.
 *
 * NOTE: this resolves the *data source*. Whether the feature is on at all is a
 * separate gate — `isHomeValueEnabled()` (HOME_VALUE_ENABLED) — checked by the
 * routes/cron before they ever call a provider.
 */

import type { HomeValueProvider } from "./provider";
import { RentCastHomeValueProvider } from "./providers/rentcast";

export * from "./provider";

let cached: HomeValueProvider | null = null;

export function getHomeValueProvider(): HomeValueProvider {
  if (cached) return cached;
  const id = (process.env.HOME_VALUE_PROVIDER ?? "rentcast").toLowerCase();
  switch (id) {
    case "rentcast":
    case "":
      cached = new RentCastHomeValueProvider();
      return cached;
    default:
      // Fail loud: an unknown provider id is a misconfiguration, not a reason
      // to silently fall back and value homes from an unintended source.
      throw new Error(
        `Unsupported HOME_VALUE_PROVIDER="${id}". The only supported value is "rentcast" (unset = rentcast).`,
      );
  }
}

/**
 * Master feature gate. Off by default so the integration can ship dark and be
 * flipped per-env (like PLAID_*_ENABLED). Accepts "true"/"1"/"yes".
 */
export function isHomeValueEnabled(): boolean {
  const raw = process.env.HOME_VALUE_ENABLED?.trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes";
}

/** Test seam — reset the memoized provider between cases. */
export function __resetHomeValueProviderForTests(): void {
  cached = null;
}
