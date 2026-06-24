/**
 * RentCast home-value provider.
 *
 * Uses RentCast's AVM endpoint (`GET /v1/avm/value`) to estimate a property's
 * current value from its address. Chosen as the first provider because it is
 * self-serve (instant API key, free tier of 50 calls/mo, paid plans above),
 * permits caching/retention (so we can store values and build monthly net-worth
 * history — which Zillow's terms forbid), and carries no branding mandate.
 *
 * Docs: https://developers.rentcast.io/reference/property-valuation
 *
 * Auth is the `X-Api-Key` header. Prices come back in whole US dollars; we
 * convert to integer cents at the boundary. All calls go through the shared
 * resilience helper (timeout + retry + circuit breaker), and every failure is
 * mapped to a classified `HomeValueError`.
 */

import {
  CircuitBreaker,
  withResilience,
  CircuitOpenError,
  RequestTimeoutError,
} from "@/lib/resilience";
import { logger } from "@/lib/log";
import {
  HomeValueError,
  formatHomeValueAddress,
  type HomeValueAddress,
  type HomeValueEstimate,
  type HomeValueProvider,
} from "../provider";

const PROVIDER_ID = "rentcast" as const;
const DEFAULT_BASE_URL = "https://api.rentcast.io/v1";

// Per-isolate circuit breaker (same model as the Plaid breaker — see resilience.ts).
const rentcastCircuitBreaker = new CircuitBreaker({ name: "rentcast", threshold: 5, resetMs: 60_000 });

function envInt(key: string, fallback: number): number {
  const raw = process.env[key];
  if (!raw) return fallback;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function resilienceConfig() {
  return {
    timeoutMs:   envInt("HOME_VALUE_REQUEST_TIMEOUT_MS", 10_000),
    maxAttempts: envInt("HOME_VALUE_RETRY_MAX", 3),
    baseDelayMs: envInt("HOME_VALUE_RETRY_BASE_DELAY_MS", 500),
    maxDelayMs:  envInt("HOME_VALUE_RETRY_MAX_DELAY_MS", 30_000),
  };
}

/** Shape of the RentCast `/avm/value` success payload (fields we read). */
interface RentCastAvmResponse {
  price?: number;
  priceRangeLow?: number;
  priceRangeHigh?: number;
  id?: string;
}

function dollarsToCents(dollars: number): number {
  return Math.round(dollars * 100);
}

export class RentCastHomeValueProvider implements HomeValueProvider {
  readonly id = PROVIDER_ID;

  async estimateByAddress(address: HomeValueAddress): Promise<HomeValueEstimate> {
    const apiKey = process.env.RENTCAST_API_KEY;
    if (!apiKey) {
      // A config error, not a user/address error — surface as `auth`.
      throw new HomeValueError({
        category: "auth",
        provider: PROVIDER_ID,
        message: "RENTCAST_API_KEY is not configured.",
      });
    }

    const line = formatHomeValueAddress(address);
    if (!line) {
      throw new HomeValueError({
        category: "invalid_request",
        provider: PROVIDER_ID,
        message: "Address is empty.",
      });
    }

    const baseUrl = process.env.RENTCAST_API_BASE_URL ?? DEFAULT_BASE_URL;
    const url = `${baseUrl}/avm/value?address=${encodeURIComponent(line)}`;
    const cfg = resilienceConfig();

    let res: Response;
    try {
      res = await withResilience(
        () =>
          fetch(url, {
            method: "GET",
            headers: { "X-Api-Key": apiKey, Accept: "application/json" },
          }),
        rentcastCircuitBreaker,
        {
          timeoutMs:   cfg.timeoutMs,
          maxAttempts: cfg.maxAttempts,
          baseDelayMs: cfg.baseDelayMs,
          maxDelayMs:  cfg.maxDelayMs,
          // Only retry transient transport failures here; HTTP-status handling
          // (429/5xx) happens after we have a Response, so a thrown error at
          // this layer is a network/timeout failure worth retrying.
          isRetryable: () => true,
        },
      );
    } catch (err) {
      if (err instanceof CircuitOpenError) {
        throw new HomeValueError({ category: "circuit_open", provider: PROVIDER_ID, message: err.message, cause: err });
      }
      if (err instanceof RequestTimeoutError) {
        throw new HomeValueError({ category: "timeout", provider: PROVIDER_ID, message: err.message, cause: err });
      }
      throw new HomeValueError({
        category: "transient",
        provider: PROVIDER_ID,
        message: `RentCast request failed: ${err instanceof Error ? err.message : "network error"}`,
        cause: err,
      });
    }

    if (!res.ok) {
      throw this.classifyHttpError(res.status, await safeText(res));
    }

    let body: RentCastAvmResponse;
    try {
      body = (await res.json()) as RentCastAvmResponse;
    } catch (err) {
      throw new HomeValueError({
        category: "transient",
        provider: PROVIDER_ID,
        message: "RentCast returned a non-JSON body.",
        cause: err,
      });
    }

    if (typeof body.price !== "number" || !Number.isFinite(body.price) || body.price <= 0) {
      // 200 with no usable estimate → treat as not_found (address resolved but
      // RentCast has no value for it).
      throw new HomeValueError({
        category: "not_found",
        provider: PROVIDER_ID,
        message: "RentCast returned no valuation for that address.",
      });
    }

    return {
      valueCents: dollarsToCents(body.price),
      rangeLowCents:
        typeof body.priceRangeLow === "number" ? dollarsToCents(body.priceRangeLow) : null,
      rangeHighCents:
        typeof body.priceRangeHigh === "number" ? dollarsToCents(body.priceRangeHigh) : null,
      // RentCast's AVM doesn't return a 0..1 confidence; the price range is the
      // uncertainty signal. Left null so the UI can show a range instead.
      confidence: null,
      // AVM is computed at request time — stamp the instant of the response.
      asOf: new Date().toISOString(),
      providerRef: typeof body.id === "string" ? body.id : null,
    };
  }

  private classifyHttpError(status: number, bodyText: string): HomeValueError {
    logger.warn("rentcast_http_error", { status, body: bodyText.slice(0, 300) });
    if (status === 401 || status === 403) {
      return new HomeValueError({ category: "auth", provider: PROVIDER_ID, message: `RentCast auth failed (HTTP ${status}).` });
    }
    if (status === 404) {
      return new HomeValueError({ category: "not_found", provider: PROVIDER_ID, message: "RentCast could not find that address." });
    }
    if (status === 429) {
      return new HomeValueError({ category: "rate_limited", provider: PROVIDER_ID, message: "RentCast rate limit / quota exceeded." });
    }
    if (status >= 500) {
      return new HomeValueError({ category: "transient", provider: PROVIDER_ID, message: `RentCast server error (HTTP ${status}).` });
    }
    return new HomeValueError({ category: "invalid_request", provider: PROVIDER_ID, message: `RentCast rejected the request (HTTP ${status}).` });
  }
}

async function safeText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return "";
  }
}
