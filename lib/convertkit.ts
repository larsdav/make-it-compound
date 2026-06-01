/**
 * ConvertKit (newsletter / product-update) channel sync — best-effort.
 *
 * Newsletter + product_updates live in ConvertKit, NOT in our DB send path:
 * the marketing site captures subscribers via /api/subscribe, and broadcasts
 * are sent from the CK dashboard. So when a signed-in user toggles those
 * channels in settings we must propagate the change to CK, otherwise the
 * toggle is a false promise (and a CAN-SPAM/GDPR gap — an in-app "unsubscribe"
 * that doesn't actually stop the mail).
 *
 * This module is intentionally BEST-EFFORT. Every function:
 *   • no-ops (returns false) when CK isn't configured for this env, so dev /
 *     preview deploys without CK secrets don't error,
 *   • swallows network/API failures and logs them — the caller persists the
 *     local toggle regardless so the UI never appears broken.
 *
 * Channel → CK tag map:
 *   newsletter       → CONVERTKIT_TAG_ID_AUDIENCE_CONSUMER
 *   product_updates  → CONVERTKIT_TAG_ID_PRODUCT_UPDATES (optional)
 *
 * v3 API surface used:
 *   POST   /v3/tags/{tag}/subscribe              (subscribe + tag)
 *   GET    /v3/subscribers?email_address=…       (resolve subscriber id)
 *   DELETE /v3/subscribers/{id}/tags/{tag}       (remove a single tag)
 */

import { logger } from "@/lib/log";

const log = logger.child({ module: "convertkit" });

const CK_BASE = "https://api.convertkit.com/v3";

export type CkChannel = "newsletter" | "product_updates";

function tagForChannel(channel: CkChannel): string | undefined {
  return channel === "newsletter"
    ? process.env.CONVERTKIT_TAG_ID_AUDIENCE_CONSUMER
    : process.env.CONVERTKIT_TAG_ID_PRODUCT_UPDATES;
}

/**
 * Apply a single channel subscribe/unsubscribe to ConvertKit for one email.
 * Returns true when the CK side-effect was attempted and succeeded, false on
 * any not-configured / not-found / error condition (all non-fatal).
 */
export async function syncConvertKitChannel(
  email: string,
  channel: CkChannel,
  subscribed: boolean,
  firstName?: string | null,
): Promise<boolean> {
  const apiKey = process.env.CONVERTKIT_API_KEY;
  const tagId  = tagForChannel(channel);
  if (!apiKey || !tagId) {
    // Not configured for this env (or no product-updates tag) — local toggle
    // still persists; CK just isn't kept in lock-step here.
    return false;
  }

  try {
    if (subscribed) {
      const res = await fetch(`${CK_BASE}/tags/${tagId}/subscribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ api_key: apiKey, email, first_name: firstName ?? "" }),
      });
      if (!res.ok) {
        log.warn("ck_subscribe_failed", { channel, status: res.status });
        return false;
      }
      return true;
    }

    // Unsubscribe from a single channel = remove that tag from the subscriber.
    // CK has no remove-tag-by-email endpoint, so resolve the subscriber id first.
    const subId = await resolveSubscriberId(email, apiKey);
    if (!subId) {
      // No subscriber row = nothing to remove; treat as a successful no-op.
      return true;
    }
    const del = await fetch(`${CK_BASE}/subscribers/${subId}/tags/${tagId}?api_key=${encodeURIComponent(apiKey)}`, {
      method: "DELETE",
    });
    if (!del.ok) {
      log.warn("ck_tag_remove_failed", { channel, status: del.status });
      return false;
    }
    return true;
  } catch (err) {
    log.warn("ck_sync_threw", { channel, err: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

async function resolveSubscriberId(email: string, apiKey: string): Promise<number | null> {
  const url = `${CK_BASE}/subscribers?api_key=${encodeURIComponent(apiKey)}&email_address=${encodeURIComponent(email)}`;
  const res = await fetch(url);
  if (!res.ok) return null;
  const json = (await res.json()) as { subscribers?: Array<{ id?: number }> };
  return json.subscribers?.[0]?.id ?? null;
}
