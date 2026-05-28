/**
 * Revoke every active Plaid Item for a given user.
 *
 * Called from two places:
 *   • lib/lifecycle/deletion.hardDeleteUser   — final account erase
 *   • app/api/webhooks/stripe                  — when a subscription is
 *                                                cancelled, so we stop
 *                                                paying Plaid for an Item
 *                                                we no longer need
 *
 * For each Item:
 *   1. Decrypt the access token
 *   2. Call /item/remove via callPlaid (retry/timeout/circuit-breaker)
 *   3. Set plaid_items.status = 'disconnected' regardless of Plaid's response
 *      — locally we're done with this Item; Plaid token revocation is
 *      best-effort because tokens expire on their own anyway
 *   4. Audit log
 *
 * Returns counters so callers can log a summary.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { createPlaidClient, callPlaid, classifyPlaidError } from "@/lib/plaid";
import { decryptPlaidAccessToken } from "@/lib/encryption";
import { auditAction } from "@/lib/audit";

export interface RevokeAllResult {
  attempted:   number;
  revoked:     number;
  failed:      number;
  skippedDev:  number;
}

/**
 * @param reason  Short tag stored in the audit metadata (e.g. "account_deletion",
 *                "subscription_cancelled"). Lets ops trace why a revocation
 *                happened from the audit log alone.
 */
export async function revokeAllUserPlaidItems(
  userId: string,
  reason: string,
): Promise<RevokeAllResult> {
  const env = await getEnvAsync();

  const { results: items } = await env.DB_CORE
    .prepare(
      `SELECT id, item_id, access_token_encrypted FROM plaid_items
       WHERE user_id = ? AND status != 'disconnected'`,
    )
    .bind(userId)
    .all<{ id: string; item_id: string; access_token_encrypted: string }>();

  if (!items || items.length === 0) {
    return { attempted: 0, revoked: 0, failed: 0, skippedDev: 0 };
  }

  let plaidClient: ReturnType<typeof createPlaidClient> | null = null;
  try {
    plaidClient = createPlaidClient();
  } catch {
    // Plaid not configured (dev). Mark all as disconnected locally and log.
    plaidClient = null;
  }

  // Loud guard: in production a missing Plaid client means we're flipping
  // status locally without actually telling Plaid to stop billing. The old
  // code counted these as `revoked++` which masked the misconfiguration in
  // every audit + summary. Log the failure mode so on-call can spot it.
  const isProd = !!(env as unknown as { PLAID_ENV?: string }).PLAID_ENV
    && (env as unknown as { PLAID_ENV?: string }).PLAID_ENV === "production";
  if (!plaidClient && isProd) {
    console.error(
      "[plaid/revoke] PROD revocation requested but Plaid client unavailable —",
      "items will be flipped locally, but Plaid will keep billing.",
      "user_id:", userId, "items:", items.length,
    );
  }

  let revoked    = 0;
  let failed     = 0;
  let skippedDev = 0;

  for (const item of items) {
    let plaidRevoked = false;

    if (plaidClient) {
      try {
        // Two formats supported (same as lib/plaid/sync.ts loadItem):
        //   • Legacy hex-wrapped UTF-8 of "enc:v1:..."
        //   • New: "enc:v1:..." stored directly
        const raw = item.access_token_encrypted as unknown as string;
        const encrypted = raw.startsWith("enc:v1:")
          ? raw
          : Buffer.from(raw, "hex").toString("utf8");
        const accessToken = decryptPlaidAccessToken(encrypted);
        await callPlaid(() => plaidClient!.itemRemove({ access_token: accessToken }));
        plaidRevoked = true;
        revoked++;
      } catch (err) {
        failed++;
        const { category, errorCode } = classifyPlaidError(err);
        void auditAction({
          userId,
          action:       "plaid.disconnect",
          resourceType: "plaid_item",
          resourceId:   item.id,
          success:      false,
          metadata:     { reason, error_category: category, error_code: errorCode },
        });
      }
    } else {
      // No Plaid client — local-only disconnect. Don't count toward
      // `revoked` because the Plaid API was never actually called.
      skippedDev++;
    }

    // Local disconnect regardless of Plaid outcome.
    await env.DB_CORE
      .prepare(
        "UPDATE plaid_items SET status = 'disconnected', " +
        "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
      )
      .bind(item.id)
      .run();

    if (plaidRevoked) {
      void auditAction({
        userId,
        action:       "plaid.disconnect",
        resourceType: "plaid_item",
        resourceId:   item.id,
        success:      true,
        metadata:     { reason },
      });
    }
  }

  return { attempted: items.length, revoked, failed, skippedDev };
}
