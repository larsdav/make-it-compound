/**
 * StoreKit in-app purchases — iOS ONLY for now (Android stays login-only
 * with the G0 anti-steering copy until Play Billing lands; Part 2 of
 * docs/apple-iap-plan.md).
 *
 * Flow contract (specs/subscriptions-and-billing.md §Apple IAP): the client
 * NEVER decides entitlement. A purchase produces a transactionId; we POST it
 * to /api/billing/apple/verify, the server fetches authoritative state from
 * the App Store Server API and writes the subscriptions row, and only THEN
 * do we finish the StoreKit transaction. Boot refetch flips the gate.
 * Verify is idempotent — retries, restores, and replays all converge.
 *
 * `appAccountToken` is set to the Supabase user id (a UUID) at purchase
 * time; the server refuses a transaction whose token belongs to a different
 * account (`wrong_account`) rather than re-homing it.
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
import { APPLE_IAP_PRODUCTS, APPLE_IAP_SKUS, type StorePlan, type StoreTier } from "@compound/shared";
import type { BootSubscription, MobileBootResponse } from "@compound/shared";
import { api, ApiError } from "./api";

/** IAP exists only on iOS builds; every purchase surface gates on this. */
export const isIapAvailable = Platform.OS === "ios";

/** StoreKit error code for the user closing the payment sheet — not an error. */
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
}

/** Load our subscription products from the store, classified into options. */
export async function loadPlanOptions(): Promise<PlanOption[]> {
  await ensureConnection();
  // fetchProducts returns a platform union (Product[] | ProductSubscription[]
  // | null) — every member shares ProductCommon's id/displayPrice, which is
  // all we consume.
  const products = ((await fetchProducts({ skus: [...APPLE_IAP_SKUS], type: "subs" })) ??
    []) as ReadonlyArray<{ id: string; displayPrice: string }>;
  const options: PlanOption[] = [];
  for (const p of products) {
    const meta = APPLE_IAP_PRODUCTS[p.id];
    if (!meta) continue;
    options.push({ sku: p.id, plan: meta.plan, tier: meta.tier, displayPrice: p.displayPrice });
  }
  return options;
}

/** Server round-trip. Retries transient `transaction_not_found` (Apple-side
 *  propagation right after a purchase can lag the API by a moment). */
async function verifyWithServer(transactionId: string): Promise<void> {
  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; ; attempt++) {
    try {
      await api.billing.appleVerify(transactionId);
      return;
    } catch (err) {
      const retryable =
        err instanceof ApiError && err.code === "transaction_not_found" && attempt < MAX_ATTEMPTS;
      if (!retryable) throw err;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
}

function transactionIdOf(purchase: Purchase): string | null {
  const id = (purchase as { transactionId?: string | null }).transactionId;
  return id ? String(id) : null;
}

/**
 * Purchase a subscription and wait until the SERVER has granted it.
 * Resolves after verify + finishTransaction; rejects with the StoreKit error
 * (code `user-cancelled` for a closed sheet) or the ApiError from verify.
 */
export async function purchaseSubscription(sku: string, userId: string): Promise<void> {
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
          const transactionId = transactionIdOf(purchase);
          if (!transactionId) throw new Error("purchase event without transactionId");
          await verifyWithServer(transactionId);
          // Only finish AFTER the server granted — an unfinished transaction
          // replays on next launch, so a crashed verify is never lost.
          await finishTransaction({ purchase, isConsumable: false });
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
        android: { skus: [sku] }, // unreachable (isIapAvailable gates) — typed completeness
      },
      type: "subs",
    }).catch((err: unknown) => settle(() => reject(err)));
  });
}

/**
 * Restore: verify every owned Compound transaction with the server.
 * Returns how many verified — 0 means nothing to restore. Also the recovery
 * path for a purchase whose verify was interrupted (idempotent server-side).
 */
export async function restoreSubscriptions(): Promise<number> {
  await ensureConnection();
  const purchases = await getAvailablePurchases();
  let verified = 0;
  for (const purchase of purchases) {
    if (!APPLE_IAP_PRODUCTS[purchase.productId]) continue;
    const transactionId = transactionIdOf(purchase);
    if (!transactionId) continue;
    try {
      await verifyWithServer(transactionId);
      await finishTransaction({ purchase, isConsumable: false }).catch(() => {});
      verified++;
    } catch {
      // Per-transaction failures (e.g. wrong_account on a shared device) must
      // not abort the rest; the caller reports the aggregate.
    }
  }
  return verified;
}
