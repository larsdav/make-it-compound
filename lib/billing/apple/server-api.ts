/**
 * App Store Server API client — the TRUST BOUNDARY of the Apple integration.
 *
 * Trust model (docs/apple-iap-plan.md §Architecture): we never chain-verify
 * Apple's JWS payloads locally (Node x509 machinery is unreliable in
 * workerd). Instead, every inbound signed payload — a webhook notification
 * OR a client-submitted transaction — is an untrusted HINT from which we
 * extract a transaction id; the AUTHORITATIVE state is then fetched from
 * this API over TLS to apple.com, authenticated by OUR ES256 JWT. A forged
 * inbound payload can only trigger a re-fetch of real state — a no-op.
 * Consequently the JWS payloads *inside this API's TLS response* are decoded
 * without signature verification on purpose.
 *
 * ENVIRONMENT FALLBACK IS MANDATORY: App Review purchases run in the SANDBOX
 * environment against the production app. The client tries the primary env
 * (APPLE_IAP_ENV) and on transaction-not-found retries the other. Without
 * this, the reviewer's own test purchase never entitles → rejection.
 */

import { appleApiJwt } from "./jwt";

const PRODUCTION_BASE = "https://api.storekit.itunes.apple.com";
const SANDBOX_BASE    = "https://api.storekit-sandbox.itunes.apple.com";
const REQUEST_TIMEOUT_MS = 10_000;

export interface AppleIapConfig {
  issuerId:      string;
  keyId:         string;
  privateKeyPem: string;
  bundleId:      string;
  primaryEnv:    "sandbox" | "production";
}

/**
 * Read the Apple IAP config from the environment. Null when unset — the
 * feature ships dark; routes answer 503 `apple_not_configured`.
 */
export function appleIapConfig(): AppleIapConfig | null {
  const issuerId      = process.env.APPLE_IAP_ISSUER_ID;
  const keyId         = process.env.APPLE_IAP_KEY_ID;
  const privateKeyPem = process.env.APPLE_IAP_PRIVATE_KEY;
  if (!issuerId || !keyId || !privateKeyPem) return null;
  return {
    issuerId,
    keyId,
    privateKeyPem,
    bundleId:   process.env.APPLE_IAP_BUNDLE_ID ?? "com.makeitcompound.app",
    primaryEnv: process.env.APPLE_IAP_ENV === "production" ? "production" : "sandbox",
  };
}

/** Non-404 API failure (auth, rate limit, 5xx). 404s surface as `null` state. */
export class AppleApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly apiErrorCode?: number,
  ) {
    super(message);
    this.name = "AppleApiError";
  }
}

/**
 * Decode a JWS payload segment WITHOUT verifying its signature. Only ever
 * call this on (a) payloads inside an authenticated TLS response from Apple
 * (trusted by transport) or (b) inbound hints whose content is never trusted.
 */
export function decodeJwsPayload<T>(jws: string): T | null {
  const parts = jws.split(".");
  const payloadSegment = parts.length === 3 ? parts[1] : undefined;
  if (!payloadSegment) return null;
  try {
    const b64 = payloadSegment.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch {
    return null;
  }
}

/** Decoded JWSTransaction fields we consume (subset). */
interface TransactionPayload {
  originalTransactionId?: string;
  transactionId?:         string;
  productId?:             string;
  expiresDate?:           number;
  purchaseDate?:          number;
  appAccountToken?:       string;
  inAppOwnershipType?:    string;
  revocationDate?:        number;
}

/** Decoded JWSRenewalInfo fields we consume (subset). */
interface RenewalInfoPayload {
  autoRenewStatus?:       number;
  originalTransactionId?: string;
}

interface StatusesResponse {
  environment?: string;
  bundleId?:    string;
  data?: Array<{
    subscriptionGroupIdentifier?: string;
    lastTransactions?: Array<{
      status?:                number;
      originalTransactionId?: string;
      signedTransactionInfo?: string;
      signedRenewalInfo?:     string;
    }>;
  }>;
}

/**
 * Normalized authoritative subscription state — the ONLY shape the sync
 * writer consumes. Keeping raw JWS handling inside this module lets tests
 * mock a single function with plain objects.
 */
export interface AppleSubscriptionState {
  environment:           "Sandbox" | "Production";
  originalTransactionId: string;
  productId:             string;
  /** Apple status: 1 active · 2 expired · 3 billing retry · 4 grace · 5 revoked. */
  status:                number;
  expiresDateMs:         number | null;
  purchaseDateMs:        number | null;
  appAccountToken:       string | null;
  ownershipType:         string | null;
  autoRenewStatus:       number | null;
  revocationDateMs:      number | null;
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchStatusesFromEnv(
  cfg: AppleIapConfig,
  base: string,
  transactionId: string,
): Promise<StatusesResponse | "not_found"> {
  const token = await appleApiJwt(cfg);
  const res = await fetchWithTimeout(
    `${base}/inApps/v1/subscriptions/${encodeURIComponent(transactionId)}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (res.status === 404) return "not_found";
  if (!res.ok) {
    let apiErrorCode: number | undefined;
    try {
      const body = (await res.json()) as { errorCode?: number };
      apiErrorCode = body?.errorCode;
    } catch { /* non-JSON error body */ }
    throw new AppleApiError(`App Store Server API ${res.status}`, res.status, apiErrorCode);
  }
  return (await res.json()) as StatusesResponse;
}

/**
 * Fetch + normalize the authoritative state for a subscription, by ANY
 * transaction id belonging to it. Tries the primary env, falls back to the
 * other on not-found AND on hard errors — verified live 2026-07-27: the
 * PRODUCTION API 401s for this app while its release/agreement state is
 * still pending at Apple, while sandbox authenticates fine, and App Review
 * purchases are sandbox transactions. Falling back only on 404 would have
 * broken the reviewer's purchase whenever production is still gated. The
 * primary's error is preserved and thrown only when the fallback can't
 * answer either. Returns null when neither env knows the transaction. When
 * a group carries several last-transactions (rare), the latest expiry wins.
 */
export async function fetchAppleSubscriptionState(
  cfg: AppleIapConfig,
  transactionId: string,
): Promise<AppleSubscriptionState | null> {
  const primary  = cfg.primaryEnv === "production" ? PRODUCTION_BASE : SANDBOX_BASE;
  const fallback = cfg.primaryEnv === "production" ? SANDBOX_BASE : PRODUCTION_BASE;

  let primaryError: AppleApiError | null = null;
  let body: StatusesResponse | "not_found";
  try {
    body = await fetchStatusesFromEnv(cfg, primary, transactionId);
  } catch (err) {
    if (!(err instanceof AppleApiError)) throw err;
    primaryError = err;
    body = "not_found";
  }
  if (body === "not_found") {
    try {
      body = await fetchStatusesFromEnv(cfg, fallback, transactionId);
    } catch (err) {
      // Both environments failed hard — surface the primary's error when it
      // had one (that's the env we EXPECTED to answer), else the fallback's.
      throw primaryError ?? err;
    }
    if (body === "not_found") {
      // A hard-failed primary means "unknown", not "doesn't exist" — don't
      // let a gated production env masquerade as transaction_not_found.
      if (primaryError) throw primaryError;
      return null;
    }
  }

  let best: AppleSubscriptionState | null = null;
  for (const group of body.data ?? []) {
    for (const last of group.lastTransactions ?? []) {
      const txn = last.signedTransactionInfo
        ? decodeJwsPayload<TransactionPayload>(last.signedTransactionInfo)
        : null;
      const renewal = last.signedRenewalInfo
        ? decodeJwsPayload<RenewalInfoPayload>(last.signedRenewalInfo)
        : null;
      const originalTransactionId = last.originalTransactionId ?? txn?.originalTransactionId;
      if (!originalTransactionId || !txn?.productId || typeof last.status !== "number") continue;

      const candidate: AppleSubscriptionState = {
        environment:           body.environment === "Production" ? "Production" : "Sandbox",
        originalTransactionId,
        productId:             txn.productId,
        status:                last.status,
        expiresDateMs:         typeof txn.expiresDate === "number" ? txn.expiresDate : null,
        purchaseDateMs:        typeof txn.purchaseDate === "number" ? txn.purchaseDate : null,
        appAccountToken:       txn.appAccountToken ?? null,
        ownershipType:         txn.inAppOwnershipType ?? null,
        autoRenewStatus:       typeof renewal?.autoRenewStatus === "number" ? renewal.autoRenewStatus : null,
        revocationDateMs:      typeof txn.revocationDate === "number" ? txn.revocationDate : null,
      };
      if (!best || (candidate.expiresDateMs ?? 0) > (best.expiresDateMs ?? 0)) best = candidate;
    }
  }
  return best;
}
