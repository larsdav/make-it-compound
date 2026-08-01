/**
 * Store in-app purchases — StoreKit 2 on iOS, Play Billing on Android
 * (Part 2 of docs/apple-iap-plan.md; both ride the same expo-iap surface).
 *
 * Flow contract (specs/subscriptions-and-billing.md §Store billing): the
 * client NEVER decides entitlement. A purchase produces a server ref
 * (iOS: transactionId, Android: purchaseToken); we POST it to the store's
 * verify endpoint, the server fetches authoritative state from the store's
 * server API and writes the subscriptions row (on Android it also
 * ACKNOWLEDGES the purchase — Google's 3-day auto-refund guard), and only
 * THEN do we finish the store transaction. Boot refetch flips the gate.
 * Verify is idempotent — retries, restores, and replays all converge.
 *
 * User correlation is stamped at purchase time with the Supabase user id
 * (a UUID): `appAccountToken` on iOS, `obfuscatedAccountId` on Android. The
 * server refuses a purchase whose stamp belongs to a different account
 * (`wrong_account`) rather than re-homing it.
 *
 * Android delta: Play's product model is subscription → base plans → offers,
 * so a purchase needs the OFFER TOKEN from the loaded product (PlanOption
 * carries it); iOS options carry null.
 */

import { Platform } from "react-native";
import {
  initConnection,
  fetchProducts,
  requestPurchase,
  finishTransaction,
  getAvailablePurchases,
  purchaseUpdatedListener,
  purchaseErrorListener,
  type Purchase,
} from "expo-iap";
import {
  APPLE_IAP_PRODUCTS,
  APPLE_IAP_SKUS,
  GOOGLE_PLAY_SKUS,
  classifyGooglePlayProduct,
  type StorePlan,
  type StoreTier,
} from "@compound/shared";
import type { BootSubscription, MobileBootResponse } from "@compound/shared";
import { api, ApiError } from "./api";

/** IAP exists on both store platforms; every purchase surface gates on this. */
export const isIapAvailable = Platform.OS === "ios" || Platform.OS === "android";

/** Store error code for the user closing the payment sheet — not an error. */
export const IAP_USER_CANCELLED = "user-cancelled";

/**
 * Whether purchase surfaces should show for this boot snapshot. Hidden when
 * the user is already paying (any provider), covered by a sponsor or a
 * household owner's sub, or when there's nothing IAP could add. Coaches are
 * excluded by their callers (coach billing is web-only).
 */
export function canPurchaseSubscription(boot: {
  subscription: BootSubscription | null;
  sponsorship?: MobileBootResponse["sponsorship"];
  householdCovered?: boolean;
}): boolean {
  if (!isIapAvailable) return false;
  if (boot.sponsorship?.covering) return false;
  if (boot.householdCovered) return false;
  const sub = boot.subscription;
  if (!sub) return true;
  if (sub.plan === "free_trial") return true; // convert during/after the local trial
  return sub.status === "cancelled"; // win-back; live paid subs manage, not purchase
}

let connected = false;
async function ensureConnection(): Promise<void> {
  if (connected) return;
  await initConnection();
  connected = true;
}

export interface PlanOption {
  sku:          string;
  plan:         StorePlan;
  tier:         StoreTier;
  /** Store-localized price string (e.g. "$9.99") — never hardcode dollars. */
  displayPrice: string;
  /** Play base-plan offer token — required to purchase on Android; null on iOS. */
  offerToken:   string | null;
}

/** Android product shape we consume (subset of expo-iap's ProductSubscriptionAndroid). */
interface AndroidSubscriptionProduct {
  id: string;
  subscriptionOffers?: ReadonlyArray<{
    basePlanIdAndroid?: string | null;
    offerTokenAndroid?: string | null;
    displayPrice: string;
  }> | null;
}

/** Load our subscription products from the store, classified into options. */
export async function loadPlanOptions(): Promise<PlanOption[]> {
  await ensureConnection();
  if (Platform.OS === "android") {
    const products = ((await fetchProducts({ skus: [...GOOGLE_PLAY_SKUS], type: "subs" })) ??
      []) as ReadonlyArray<AndroidSubscriptionProduct>;
    const options: PlanOption[] = [];
    for (const p of products) {
      for (const offer of p.subscriptionOffers ?? []) {
        const meta = classifyGooglePlayProduct(p.id, offer.basePlanIdAndroid);
        if (!meta || !offer.offerTokenAndroid) continue;
        // No promotional offers are configured in Play Console, so each base
        // plan surfaces exactly one offer: itself.
        options.push({
          sku:          p.id,
          plan:         meta.plan,
          tier:         meta.tier,
          displayPrice: offer.displayPrice,
          offerToken:   offer.offerTokenAndroid,
        });
      }
    }
    return options;
  }
  // iOS — flat product ids; every member shares ProductCommon's
  // id/displayPrice, which is all we consume.
  const products = ((await fetchProducts({ skus: [...APPLE_IAP_SKUS], type: "subs" })) ??
    []) as ReadonlyArray<{ id: string; displayPrice: string }>;
  const options: PlanOption[] = [];
  for (const p of products) {
    const meta = APPLE_IAP_PRODUCTS[p.id];
    if (!meta) continue;
    options.push({ sku: p.id, plan: meta.plan, tier: meta.tier, displayPrice: p.displayPrice, offerToken: null });
  }
  return options;
}

/** The id the server verifies by: iOS transactionId, Android purchaseToken. */
function serverRefOf(purchase: Purchase): string | null {
  if (Platform.OS === "android") {
    const token = (purchase as { purchaseToken?: string | null }).purchaseToken;
    return token ? String(token) : null;
  }
  const id = (purchase as { transactionId?: string | null }).transactionId;
  return id ? String(id) : null;
}

/** Server round-trip. Retries transient `transaction_not_found` (store-side
 *  propagation right after a purchase can lag the server API by a moment). */
async function verifyWithServer(ref: string): Promise<void> {
  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; ; attempt++) {
    try {
      if (Platform.OS === "android") await api.billing.googleVerify(ref);
      else await api.billing.appleVerify(ref);
      return;
    } catch (err) {
      const retryable =
        err instanceof ApiError && err.code === "transaction_not_found" && attempt < MAX_ATTEMPTS;
      if (!retryable) throw err;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
}

/**
 * Purchase a subscription and wait until the SERVER has granted it.
 * Resolves after verify + finishTransaction; rejects with the store error
 * (code `user-cancelled` for a closed sheet) or the ApiError from verify.
 * `offerToken` comes from the selected PlanOption (Android; null on iOS).
 */
export async function purchaseSubscription(
  sku: string,
  userId: string,
  offerToken: string | null = null,
): Promise<void> {
  await ensureConnection();
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      updSub.remove();
      errSub.remove();
      fn();
    };
    const updSub = purchaseUpdatedListener((purchase) => {
      void (async () => {
        try {
          const ref = serverRefOf(purchase);
          if (!ref) throw new Error("purchase event without a server ref");
          await verifyWithServer(ref);
          // Only finish AFTER the server granted — an unfinished transaction
          // replays on next launch, so a crashed verify is never lost. Finish
          // failures are swallowed: entitlement is already server-side, and
          // Android's finish (acknowledge) usually lost the race to the
          // server's own acknowledge, which is the desired outcome.
          await finishTransaction({ purchase, isConsumable: false }).catch(() => {});
          settle(resolve);
        } catch (err) {
          settle(() => reject(err));
        }
      })();
    });
    const errSub = purchaseErrorListener((error) => {
      settle(() => reject(Object.assign(new Error(error.message), { code: error.code })));
    });
    requestPurchase({
      request: {
        ios: { sku, appAccountToken: userId },
        android: {
          skus: [sku],
          ...(offerToken ? { subscriptionOffers: [{ sku, offerToken }] } : {}),
          obfuscatedAccountId: userId,
        },
      },
      type: "subs",
    }).catch((err: unknown) => settle(() => reject(err)));
  });
}

/**
 * Restore: verify every owned Compound purchase with the server.
 * Returns how many verified — 0 means nothing to restore. Also the recovery
 * path for a purchase whose verify was interrupted (idempotent server-side).
 */
export async function restoreSubscriptions(): Promise<number> {
  await ensureConnection();
  const purchases = await getAvailablePurchases();
  const ourAndroidSkus = new Set(GOOGLE_PLAY_SKUS);
  let verified = 0;
  for (const purchase of purchases) {
    const isOurs =
      Platform.OS === "android"
        ? ourAndroidSkus.has(purchase.productId)
        : Boolean(APPLE_IAP_PRODUCTS[purchase.productId]);
    if (!isOurs) continue;
    const ref = serverRefOf(purchase);
    if (!ref) continue;
    try {
      await verifyWithServer(ref);
      await finishTransaction({ purchase, isConsumable: false }).catch(() => {});
      verified++;
    } catch {
      // Per-transaction failures (e.g. wrong_account on a shared device) must
      // not abort the rest; the caller reports the aggregate.
    }
  }
  return verified;
}
