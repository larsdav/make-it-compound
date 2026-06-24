/**
 * Home-value provider interface — the contract every AVM (automated valuation
 * model) data source implements.
 *
 * Call sites import `getHomeValueProvider()` from `@/lib/home-value` and use the
 * `HomeValueProvider` interface — never a concrete provider directly. This keeps
 * the feature (net-worth property valuation) source-agnostic: RentCast is the
 * first and only implementation today, but ATTOM Data — or, if its terms ever
 * permit, Zillow's Zestimate API — drops in as another `providers/*.ts` file
 * behind this one interface rather than a feature-wide rewrite. (Mirrors the
 * `getBillingProvider()` abstraction in lib/billing.)
 *
 * Why not Zillow today: Zillow retired its self-serve public API (2021); the
 * gated Zestimate API's terms forbid storing values (no monthly history) and
 * mandate Zillow branding next to every figure — incompatible with an embedded,
 * monthly-refreshed net-worth widget. RentCast permits caching and carries no
 * branding mandate. See docs/home-value-integration.md.
 */

/**
 * A US property address to value. Providers accept either a single-line address
 * or structured components; RentCast takes a single concatenated line, so the
 * canonical form here is `line1` + optional components that callers may keep for
 * display/normalization. `formatHomeValueAddress()` builds the provider string.
 */
export interface HomeValueAddress {
  line1: string;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
}

/**
 * A single point-in-time valuation. All money is integer cents (the app's
 * end-to-end currency unit). `confidence` is 0..1 when the provider supplies it
 * (RentCast does not — it returns a price range instead), else null. `asOf` is
 * an ISO-8601 instant; AVMs are computed at request time, so this is normally
 * "now" stamped by the provider impl. `providerRef` is the provider's stable
 * property id when available, for future targeted refreshes.
 */
export interface HomeValueEstimate {
  valueCents: number;
  rangeLowCents: number | null;
  rangeHighCents: number | null;
  confidence: number | null;
  asOf: string;
  providerRef: string | null;
}

export type HomeValueErrorCategory =
  | "not_found"       // address didn't resolve to a property, or no AVM available
  | "rate_limited"    // provider 429 / quota exhausted
  | "invalid_request" // malformed address / 4xx that isn't auth or rate-limit
  | "auth"            // missing/invalid API key (401/403) — a config error
  | "transient"       // 5xx / network — retryable
  | "circuit_open"    // our circuit breaker fired
  | "timeout"         // our per-call timeout fired
  | "unknown";

/**
 * Classified error from any home-value provider. Callers branch on `.category`
 * (e.g. surface "we couldn't find that address" for not_found, retry/queue for
 * transient) rather than parsing provider-specific messages.
 */
export class HomeValueError extends Error {
  readonly category: HomeValueErrorCategory;
  readonly provider: string;
  /** True when retrying the same call later might succeed. */
  readonly retryable: boolean;

  constructor(opts: {
    category: HomeValueErrorCategory;
    provider: string;
    message: string;
    cause?: unknown;
  }) {
    super(opts.message, opts.cause != null ? { cause: opts.cause } : undefined);
    this.name = "HomeValueError";
    this.category = opts.category;
    this.provider = opts.provider;
    this.retryable =
      opts.category === "transient" ||
      opts.category === "rate_limited" ||
      opts.category === "timeout" ||
      opts.category === "circuit_open";
  }
}

export interface HomeValueProvider {
  /** Stable provider id, e.g. "rentcast". */
  readonly id: string;
  /**
   * Estimate a home's current value from its address. Throws `HomeValueError`
   * (classified) on failure — never returns a sentinel.
   */
  estimateByAddress(address: HomeValueAddress): Promise<HomeValueEstimate>;
}

/** Build the single-line address string providers expect. */
export function formatHomeValueAddress(addr: HomeValueAddress): string {
  return [
    addr.line1?.trim(),
    addr.city?.trim(),
    addr.state?.trim(),
    addr.postalCode?.trim(),
  ]
    .filter((p): p is string => !!p && p.length > 0)
    .join(", ");
}
