/**
 * Google Play Developer API client — the TRUST BOUNDARY of the Play
 * integration (the Google twin of lib/billing/apple/server-api.ts).
 *
 * Trust model (docs/apple-iap-plan.md Part 2): every inbound payload — an
 * RTDN Pub/Sub push OR a client-submitted purchase token — is an untrusted
 * HINT. Authoritative state is always fetched from
 * `purchases.subscriptionsv2.get`, authenticated by OUR service-account
 * token over TLS to googleapis.com. A forged POST can only trigger a
 * re-fetch of real state — a no-op. No local verification of Play payloads.
 *
 * The ONE Google-specific hard requirement lives next to this client:
 * subscription purchases must be ACKNOWLEDGED within 3 days or Google
 * auto-refunds and revokes them (`acknowledgeGooglePurchase`; called by the
 * sync writer the moment entitlement is granted).
 */

import { logger } from "@/lib/log";
import {
  parseGoogleServiceAccount,
  mintAndroidPublisherToken,
  type GooglePlayServiceAccount,
} from "./service-account";

const log = logger.child({ module: "billing.google.play-api" });

const API_BASE = "https://androidpublisher.googleapis.com/androidpublisher/v3";
const REQUEST_TIMEOUT_MS = 10_000;

export interface GooglePlayConfig {
  serviceAccount: GooglePlayServiceAccount;
  packageName:    string;
  /** Expected `aud` of the Pub/Sub push OIDC token (null disables the check). */
  rtdnAudience:   string | null;
}

/**
 * Read the Google Play config from the environment. Null when the secret is
 * unset — the feature ships dark; routes answer 503 `google_not_configured`.
 * A PRESENT-but-malformed secret also returns null, loudly (a typo'd secret
 * must fail dark at the route, not crash the webhook).
 */
export function googlePlayConfig(): GooglePlayConfig | null {
  const rawSa = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  if (!rawSa) return null;
  let serviceAccount: GooglePlayServiceAccount;
  try {
    serviceAccount = parseGoogleServiceAccount(rawSa);
  } catch (err) {
    log.error("google_play_service_account_invalid", {
      err,
      fingerprint: ["billing", "google_play_service_account_invalid"],
    });
    return null;
  }
  return {
    serviceAccount,
    packageName:  process.env.GOOGLE_PLAY_PACKAGE_NAME ?? "com.makeitcompound.app",
    rtdnAudience: process.env.GOOGLE_PLAY_RTDN_AUDIENCE ?? null,
  };
}

/** Non-not-found API failure (auth, rate limit, 5xx). */
export class GoogleApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "GoogleApiError";
  }
}

/**
 * Normalized authoritative subscription state — the ONLY shape the sync
 * writer consumes (mirrors AppleSubscriptionState). When a purchase carries
 * several line items (rare), the latest expiry wins.
 */
export interface GoogleSubscriptionState {
  /** The token this state was fetched by — the canonical row ref. */
  purchaseToken:        string;
  /** Prior token superseded by this purchase (upgrade/resubscribe rotation). */
  linkedPurchaseToken:  string | null;
  /** SUBSCRIPTION_STATE_* enum string from subscriptionsv2. */
  subscriptionState:    string;
  productId:            string | null;
  basePlanId:           string | null;
  expiryTimeMs:         number | null;
  startTimeMs:          number | null;
  /** Null when the field is absent (e.g. prepaid line items). */
  autoRenewEnabled:     boolean | null;
  /** obfuscatedExternalAccountId — set by our app to the purchaser's user id. */
  obfuscatedAccountId:  string | null;
  /** ACKNOWLEDGEMENT_STATE_* enum string; PENDING must be acknowledged. */
  acknowledgementState: string | null;
  /** True for license-tester purchases (`testPurchase` present). */
  isTestPurchase:       boolean;
}

interface SubscriptionPurchaseV2 {
  subscriptionState?:    string;
  startTime?:            string;
  linkedPurchaseToken?:  string;
  acknowledgementState?: string;
  testPurchase?:         unknown;
  externalAccountIdentifiers?: { obfuscatedExternalAccountId?: string };
  lineItems?: Array<{
    productId?:   string;
    expiryTime?:  string;
    offerDetails?:     { basePlanId?: string; offerId?: string };
    autoRenewingPlan?: { autoRenewEnabled?: boolean };
  }>;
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

async function authedFetch(cfg: GooglePlayConfig, url: string, init: RequestInit = {}): Promise<Response> {
  let token = await mintAndroidPublisherToken(cfg.serviceAccount);
  let res = await fetchWithTimeout(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
  if (res.status === 401) {
    // One-shot retry with a fresh token (rotated SA / stale cache) — the
    // same recovery the FCM client performs.
    token = await mintAndroidPublisherToken(cfg.serviceAccount, { forceRefresh: true });
    res = await fetchWithTimeout(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
  }
  return res;
}

function parseTimeMs(value: string | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Fetch + normalize the authoritative state for a purchase token. Returns
 * null when Play doesn't know the token (404/410, or a 400 rejecting the
 * token value itself — Play answers 400 for structurally invalid tokens).
 */
export async function fetchGoogleSubscriptionState(
  cfg: GooglePlayConfig,
  purchaseToken: string,
): Promise<GoogleSubscriptionState | null> {
  const url = `${API_BASE}/applications/${encodeURIComponent(cfg.packageName)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`;
  const res = await authedFetch(cfg, url);

  if (res.status === 404 || res.status === 410 || res.status === 400) {
    if (res.status === 400) {
      // 400 on this GET can only complain about the token path segment, but
      // log it distinctly so a systematic API-shape problem stays visible.
      log.warn("google_play_token_rejected", { status: 400 });
    }
    return null;
  }
  if (!res.ok) {
    throw new GoogleApiError(`Play Developer API ${res.status}`, res.status);
  }

  const body = (await res.json()) as SubscriptionPurchaseV2;
  if (!body.subscriptionState) return null;

  let bestItem: NonNullable<SubscriptionPurchaseV2["lineItems"]>[number] | null = null;
  let bestExpiry: number | null = null;
  for (const item of body.lineItems ?? []) {
    const expiry = parseTimeMs(item.expiryTime);
    if (!bestItem || (expiry ?? 0) > (bestExpiry ?? 0)) {
      bestItem = item;
      bestExpiry = expiry;
    }
  }

  return {
    purchaseToken,
    linkedPurchaseToken:  body.linkedPurchaseToken ?? null,
    subscriptionState:    body.subscriptionState,
    productId:            bestItem?.productId ?? null,
    basePlanId:           bestItem?.offerDetails?.basePlanId ?? null,
    expiryTimeMs:         bestExpiry,
    startTimeMs:          parseTimeMs(body.startTime),
    autoRenewEnabled:     bestItem?.autoRenewingPlan?.autoRenewEnabled ?? null,
    obfuscatedAccountId:  body.externalAccountIdentifiers?.obfuscatedExternalAccountId ?? null,
    acknowledgementState: body.acknowledgementState ?? null,
    isTestPurchase:       body.testPurchase != null,
  };
}

/**
 * Acknowledge a subscription purchase (purchases.subscriptions.acknowledge —
 * the v1 call; v2 has no acknowledge). MUST happen within 3 days of purchase
 * or Google auto-refunds and revokes. Idempotent from the caller's view: a
 * 400 here means the purchase is already acknowledged / not in an ackable
 * state (a concurrent sync won the race) — treated as success.
 */
export async function acknowledgeGooglePurchase(
  cfg: GooglePlayConfig,
  productId: string,
  purchaseToken: string,
): Promise<"acknowledged" | "already"> {
  const url = `${API_BASE}/applications/${encodeURIComponent(cfg.packageName)}/purchases/subscriptions/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(purchaseToken)}:acknowledge`;
  const res = await authedFetch(cfg, url, {
    method:  "POST",
    headers: { "Content-Type": "application/json" },
    body:    "{}",
  });
  if (res.ok) return "acknowledged";
  if (res.status === 400) {
    log.warn("google_play_ack_already", { productId });
    return "already";
  }
  throw new GoogleApiError(`Play acknowledge failed: ${res.status}`, res.status);
}
