/**
 * Revoke every active Plaid Item for a given user.
 *
 * Called from two places:
 *   • lib/lifecycle/deletion.hardDeleteUser   — final account erase
 *   • app/api/webhooks/paddle                  — when a subscription is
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
import { decryptStoredPlaidAccessToken } from "@/lib/encryption";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";

const log = logger.child({ module: "plaid.revoke" });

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
    .all<PlaidItemRow>();

  return revokeItems(env, userId, items ?? [], reason);
}

/**
 * Revoke ONLY the Plaid Items a user has flagged as orphaned (the unresolved
 * rows in `plaid_orphaned_items`) — never their healthy, still-syncing banks.
 *
 * This is the resolution path for the admin /admin/orphaned-items tool. It must
 * NOT use revokeAllUserPlaidItems: a user can own both orphaned items AND
 * healthy connected banks, and nuking everything is exactly the 2026-06-17
 * incident where resolving one orphan disconnected four live banks.
 *
 * The orphan table's `plaid_item_id` column is populated inconsistently by the
 * two detectors — stale-items.ts stores Plaid's external `item_id`, while
 * cost-alerts.ts historically stored the internal `id`. We therefore match a
 * candidate item if EITHER its internal `id` OR its Plaid `item_id` appears in
 * the unresolved orphan set, so both formats resolve correctly.
 */
export async function revokeOrphanedPlaidItems(
  userId: string,
  reason: string,
): Promise<RevokeAllResult> {
  const env = await getEnvAsync();

  const { results: items } = await env.DB_CORE
    .prepare(
      `SELECT id, item_id, access_token_encrypted FROM plaid_items
       WHERE user_id = ? AND status != 'disconnected'
         AND (
           id IN (
             SELECT plaid_item_id FROM plaid_orphaned_items
             WHERE user_id = ? AND resolved_at IS NULL
           )
           OR item_id IN (
             SELECT plaid_item_id FROM plaid_orphaned_items
             WHERE user_id = ? AND resolved_at IS NULL
           )
         )`,
    )
    .bind(userId, userId, userId)
    .all<PlaidItemRow>();

  return revokeItems(env, userId, items ?? [], reason);
}

/**
 * Revoke a SPECIFIC set of this user's Plaid Items by their internal `id`
 * (the `plaid_items.id` PK), never their whole connection set.
 *
 * The caller has already decided exactly which items are dead — e.g. the
 * /api/plaid/exchange repoint path, where re-linking a bank moves the account
 * rows onto a fresh Item and leaves the prior Item(s) as zero-account husks
 * that Plaid still bills for and fires webhooks at. Like
 * revokeOrphanedPlaidItems, this must NEVER fall back to
 * revokeAllUserPlaidItems: a user owns the vacated husks AND a live bank at the
 * same instant, and the targeting is the whole point (the 2026-06-17 incident
 * where a blanket revoke disconnected live banks).
 *
 * Disconnected items are skipped. Unknown / other-user ids are silently
 * ignored (the WHERE user_id scopes it).
 */
export async function revokePlaidItemsByInternalIds(
  userId: string,
  internalIds: string[],
  reason: string,
): Promise<RevokeAllResult> {
  const env = await getEnvAsync();
  const ids = [...new Set(internalIds)].filter((id): id is string => !!id);
  if (ids.length === 0) return { attempted: 0, revoked: 0, failed: 0, skippedDev: 0 };

  // D1 caps bound params at 100; chunk the IN(...) list at ≤90 (+1 for userId).
  const collected: PlaidItemRow[] = [];
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const placeholders = chunk.map(() => "?").join(",");
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT id, item_id, access_token_encrypted FROM plaid_items
         WHERE user_id = ? AND status != 'disconnected' AND id IN (${placeholders})`,
      )
      .bind(userId, ...chunk)
      .all<PlaidItemRow>();
    if (results) collected.push(...results);
  }

  return revokeItems(env, userId, collected, reason);
}

interface PlaidItemRow {
  id: string;
  item_id: string;
  access_token_encrypted: string;
}

/** Shared revoke loop: Plaid /item/remove (best-effort) + local disconnect +
 *  audit, for an already-selected set of items. */
async function revokeItems(
  env: Awaited<ReturnType<typeof getEnvAsync>>,
  userId: string,
  items: PlaidItemRow[],
  reason: string,
): Promise<RevokeAllResult> {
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
    log.error("prod_revocation_no_client", {
      userId,
      itemCount: items.length,
      note: "items flipped locally but Plaid will keep billing",
    });
  }

  let revoked    = 0;
  let failed     = 0;
  let skippedDev = 0;

  for (const item of items) {
    let plaidRevoked = false;

    if (plaidClient) {
      try {
        const accessToken = decryptStoredPlaidAccessToken(item.access_token_encrypted);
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
