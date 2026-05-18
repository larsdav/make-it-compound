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

import { createAdminClient } from "@/lib/supabase/admin";
import { createPlaidClient, callPlaid, classifyPlaidError } from "@/lib/plaid";
import { decryptPlaidAccessToken } from "@/lib/encryption";
import { auditAction } from "@/lib/audit";

export interface RevokeAllResult {
  attempted: number;
  revoked:   number;
  failed:    number;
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
  const admin = createAdminClient();

  const { data: items } = await admin
    .from("plaid_items")
    .select("id, item_id, access_token_encrypted")
    .eq("user_id", userId)
    .neq("status", "disconnected");

  if (!items || items.length === 0) {
    return { attempted: 0, revoked: 0, failed: 0 };
  }

  let plaidClient: ReturnType<typeof createPlaidClient> | null = null;
  try {
    plaidClient = createPlaidClient();
  } catch {
    // Plaid not configured (dev). Mark all as disconnected locally and log.
    plaidClient = null;
  }

  let revoked = 0;
  let failed  = 0;

  for (const item of items) {
    let plaidRevoked = false;

    if (plaidClient) {
      try {
        const accessToken = decryptPlaidAccessToken(
          Buffer.from(item.access_token_encrypted as unknown as string, "hex").toString("utf8")
        );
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
      // No Plaid client available — treat as a local-only disconnect.
      revoked++;
    }

    // Local disconnect regardless of Plaid outcome.
    await admin
      .from("plaid_items")
      .update({ status: "disconnected" })
      .eq("id", item.id);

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

  return { attempted: items.length, revoked, failed };
}
