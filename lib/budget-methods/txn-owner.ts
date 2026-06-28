/**
 * Resolve which household member a transaction belongs to.
 *
 * Budget-method buckets, learned rules and goal/debt links live under the
 * BUDGET OWNER, but a per-transaction MAPPING ROW must be stamped with the
 * transaction's actual owner — a household partner when they (or the owner)
 * categorize the partner's own-account spend — because the spend read keys on
 * `(user_id, transaction_id)`. Stamping the owner there would orphan the row
 * (the read for the partner's transaction would never match it).
 *
 * This resolves that writer id and DOUBLES as a visibility check: a
 * transaction id that isn't owned by anyone in the viewer's household returns
 * null, so the caller 404s instead of writing a mapping for a transaction the
 * household can't see. (Authorization for WHO may categorize is enforced
 * separately; this is the correctness/scoping half.)
 *
 * Today every household co-locates on one ledger shard (see
 * docs/ledger-sharding-runbook.md), so a single `ledgerForUser(viewerId)`
 * read with `user_id IN (household)` covers all members.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope } from "@/lib/household";

/**
 * @returns the transaction owner's user_id (a member of `viewerUserId`'s
 *   household), or null when the transaction is not visible to that household.
 */
export async function resolveHouseholdTxnOwner(
  env:           CompoundEnv,
  viewerUserId:  string,
  transactionId: string,
): Promise<string | null> {
  const scope = await getHouseholdReadScope(viewerUserId, env);
  const ph = scope.userIds.map(() => "?").join(",");
  const row = await ledgerForUser(viewerUserId, env)
    .prepare(`SELECT user_id FROM transactions WHERE id = ? AND user_id IN (${ph}) LIMIT 1`)
    .bind(transactionId, ...scope.userIds)
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
}
