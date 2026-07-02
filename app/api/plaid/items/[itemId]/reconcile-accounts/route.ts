/**
 * POST /api/plaid/items/[itemId]/reconcile-accounts
 *
 * Reconcile our local `accounts` rows for a Plaid Item against what Plaid
 * still reports, AFTER the user has run Account Select in update mode (see
 * /api/plaid/link-token/create `mode: "manage"`). Plaid has no server-side
 * "remove one account" call — the user deselects accounts in Plaid's own UI,
 * and this endpoint detects which of our rows are no longer present.
 *
 * For each account Plaid no longer returns, we DETACH it locally: flip it to
 * a frozen manual account (clear plaid_account_id / plaid_item_id, is_manual=1)
 * so the sync path stops touching it while its history + last-known balance are
 * retained. The response lists the detached accounts plus each one's
 * transaction count so the client can offer "also delete the transactions?".
 * Deleting transactions is a separate, explicit step (DELETE the now-manual
 * account via the normal account-delete path).
 *
 * Owner-only; 404 on non-owner so item ids can't be enumerated.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, apiError } from "@/lib/api-error";
import { detectUnauthorizedAccess } from "@/lib/anomaly";
import { createPlaidClient, callPlaid, classifyPlaidError } from "@/lib/plaid";
import { decryptStoredPlaidAccessToken, decryptAccountMask } from "@/lib/encryption";
import { ledgerForUser } from "@/lib/db/ledger";
import { invalidateAccountsForUser } from "@/lib/accounts-cache";
import { dbDetachPlaidAccountToManual } from "@/lib/mutations";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.plaid.reconcile-accounts" });

interface RemovedAccount {
  id: string;
  name: string;
  mask: string | null;
  transactionCount: number;
}

export async function POST(
  _req: NextRequest,
  ctx: { params: Promise<{ itemId: string }> },
) {
  const { itemId } = await ctx.params;

  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();

  const item = await env.DB_CORE
    .prepare(
      `SELECT id, user_id, access_token_encrypted, institution_name
       FROM plaid_items WHERE id = ? LIMIT 1`,
    )
    .bind(itemId)
    .first<{ id: string; user_id: string; access_token_encrypted: string; institution_name: string | null }>();

  if (!item || item.user_id !== user.id) {
    // Item exists but belongs to someone else → a real cross-user probe.
    if (item) {
      void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: itemId, resourceType: "plaid_item" });
    }
    return notFound();
  }

  // What does Plaid still report for this Item?
  let survivingPlaidIds: Set<string>;
  try {
    const accessToken = decryptStoredPlaidAccessToken(item.access_token_encrypted);
    const plaid = createPlaidClient();
    const { data } = await callPlaid(() => plaid.accountsGet({ access_token: accessToken }));
    survivingPlaidIds = new Set(data.accounts.map((a) => a.account_id));
  } catch (err) {
    const info = classifyPlaidError(err);
    log.error("accounts_get_failed", { itemId, category: info.category, errorCode: info.errorCode });
    return apiError(502, info.userMessage, { code: info.errorCode });
  }

  // Our still-linked rows for this Item.
  const stored = await env.DB_CORE
    .prepare(
      `SELECT id, name, mask, plaid_account_id FROM accounts
       WHERE user_id = ? AND plaid_item_id = ?
         AND plaid_account_id IS NOT NULL AND is_manual = 0`,
    )
    .bind(user.id, itemId)
    .all<{ id: string; name: string; mask: string | null; plaid_account_id: string }>();

  const removedRows = (stored.results ?? []).filter(
    (a) => !survivingPlaidIds.has(a.plaid_account_id),
  );

  if (removedRows.length === 0) {
    return NextResponse.json({ removed: [] as RemovedAccount[] });
  }

  // Transaction counts per removed account (compound-ledger).
  const ledger = ledgerForUser(user.id, env);
  const removed: RemovedAccount[] = [];
  for (const a of removedRows) {
    let transactionCount = 0;
    try {
      const c = await ledger
        .prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ? AND account_id = ?")
        .bind(user.id, a.id)
        .first<{ n: number }>();
      transactionCount = c?.n ?? 0;
    } catch (err) {
      log.error("txn_count_failed", { accountId: a.id, err });
    }

    // Detach immediately — these accounts are gone at Plaid, so leaving them
    // Plaid-linked would just look connected while never updating. Convert to
    // a frozen manual account (keeps history). The client's popup decides
    // whether to additionally delete the transactions (= delete this account).
    await dbDetachPlaidAccountToManual(
      env.DB_CORE as unknown as Parameters<typeof dbDetachPlaidAccountToManual>[0],
      user.id,
      a.id,
    );

    let mask: string | null = null;
    if (a.mask) {
      try { mask = decryptAccountMask(a.mask); } catch { /* leave null */ }
    }
    removed.push({ id: a.id, name: a.name, mask, transactionCount });
  }

  await invalidateAccountsForUser(user.id, env);

  void auditAction({
    userId:       user.id,
    action:       "plaid.account_removed",
    resourceType: "plaid_item",
    resourceId:   itemId,
    success:      true,
    metadata:     {
      institution:    item.institution_name,
      removed_count:  removed.length,
      account_ids:    removed.map((r) => r.id),
    },
  });

  return NextResponse.json({ removed });
}
