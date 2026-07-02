/**
 * POST /api/plaid/items/[itemId]/disconnect
 *
 * User-initiated disconnect of a single Plaid Item. Calls Plaid's
 * /item/remove to revoke the access_token at the bank, then flips
 * plaid_items.status to 'disconnected' locally. Accounts + transactions
 * stay in the DB as historical data — only new syncs stop.
 *
 * Owner-only; 404 on non-owner so disconnect endpoints can't be enumerated.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound } from "@/lib/api-error";
import { detectUnauthorizedAccess } from "@/lib/anomaly";
import { createPlaidClient, callPlaid, classifyPlaidError } from "@/lib/plaid";
import { decryptStoredPlaidAccessToken, decryptAccountMask } from "@/lib/encryption";
import { ledgerForUser } from "@/lib/db/ledger";
import { invalidateAccountsForUser } from "@/lib/accounts-cache";
import { auditAction } from "@/lib/audit";
import { track } from "@/lib/analytics/track";

export async function POST(
  _req: NextRequest,
  ctx:  { params: Promise<{ itemId: string }> },
) {
  const { itemId } = await ctx.params;

  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();

  const item = await env.DB_CORE
    .prepare(
      `SELECT id, user_id, access_token_encrypted, status, institution_name
       FROM plaid_items WHERE id = ? LIMIT 1`,
    )
    .bind(itemId)
    .first<{ id: string; user_id: string; access_token_encrypted: string; status: string; institution_name: string | null }>();

  if (!item || item.user_id !== user.id) {
    // Item exists but belongs to someone else → a real cross-user probe.
    if (item) {
      void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: itemId, resourceType: "plaid_item" });
    }
    return notFound();
  }
  if (item.status === "disconnected") return NextResponse.json({ ok: true, alreadyDisconnected: true });

  // Best-effort: revoke at Plaid. We always flip the local row to
  // 'disconnected' regardless — Plaid tokens expire on their own anyway.
  let plaidRevoked = false;
  let plaidErr: string | null = null;
  try {
    // Single source of truth for stored-token formats (any enc:v<N>: prefix,
    // legacy hex wrapping, dev plaintext) — never hand-roll the prefix check
    // here; a rotated-key `enc:v2:` token would fall through to hex decoding
    // and hand garbage to the decryptor.
    const accessToken = decryptStoredPlaidAccessToken(item.access_token_encrypted);
    const plaid = createPlaidClient();
    await callPlaid(() => plaid.itemRemove({ access_token: accessToken }));
    plaidRevoked = true;
  } catch (err) {
    const info = classifyPlaidError(err);
    plaidErr = info.errorCode;
  }

  await env.DB_CORE
    .prepare(
      "UPDATE plaid_items SET status = 'disconnected', " +
      "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
    )
    .bind(itemId)
    .run();

  // Also flag the synced accounts so the UI can hide / dim them.
  await env.DB_CORE
    .prepare(
      "UPDATE accounts SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
      "WHERE user_id = ? AND plaid_item_id = ?",
    )
    .bind(user.id, itemId)
    .run();

  // Bust the accounts-lite KV cache so the disconnected institution's accounts
  // drop out of filter dropdowns immediately instead of lingering for the 10-min
  // TTL. (The recurring-cache bust below covers streams/bills, not this.)
  await invalidateAccountsForUser(user.id, env);

  track(env, "plaid_item_removed", {
    userId:   user.id,
    metadata: { reason: "user_initiated" },
  });

  void auditAction({
    userId:       user.id,
    action:       "plaid.disconnect",
    resourceType: "plaid_item",
    resourceId:   itemId,
    success:      true,
    metadata:     {
      reason:           "user_initiated",
      institution:      item.institution_name,
      plaid_revoked:    plaidRevoked,
      plaid_error_code: plaidErr,
    },
  });

  // Surface the accounts on this Item + their transaction counts so the client
  // can offer "also delete their transaction history?". Transactions + accounts
  // are retained by default (disconnect only stops syncing) — deleting is an
  // explicit follow-up the user opts into (DELETE /api/accounts/[id], which now
  // also clears the ledger rows).
  const acctRows = await env.DB_CORE
    .prepare("SELECT id, name, mask FROM accounts WHERE user_id = ? AND plaid_item_id = ?")
    .bind(user.id, itemId)
    .all<{ id: string; name: string; mask: string | null }>();

  // Drop this Item's recurring streams. The Item is gone at Plaid, so its
  // streams can never refresh or TOMBSTONE — leaving them would surface ghost
  // subscriptions/bills, and re-linking the bank would then double them up.
  // Transactions are still retained as history (only streams are detection
  // inputs for a now-dead Item).
  try {
    const acctIds = (acctRows.results ?? []).map((a) => a.id);
    const { deleteRecurringStreamsForAccounts } = await import("@/lib/plaid/recurring");
    await deleteRecurringStreamsForAccounts(user.id, acctIds, env);
    const { invalidateRecurringCaches } = await import("@/lib/recurring");
    await invalidateRecurringCaches(user.id, env);
  } catch { /* best-effort — the 25h TTL backstops cache, streams retry next link */ }

  const ledger = ledgerForUser(user.id, env);
  const accounts: Array<{ id: string; name: string; mask: string | null; transactionCount: number }> = [];
  for (const a of acctRows.results ?? []) {
    let transactionCount = 0;
    try {
      const c = await ledger
        .prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ? AND account_id = ?")
        .bind(user.id, a.id)
        .first<{ n: number }>();
      transactionCount = c?.n ?? 0;
    } catch { /* best-effort count — leave 0 */ }
    let mask: string | null = null;
    if (a.mask) { try { mask = decryptAccountMask(a.mask); } catch { /* leave null */ } }
    accounts.push({ id: a.id, name: a.name, mask, transactionCount });
  }

  if (!plaidRevoked) {
    return NextResponse.json({
      ok: true,
      plaidRevoked: false,
      note: "Bank disconnected locally; Plaid revocation will retry automatically.",
      accounts,
    });
  }
  return NextResponse.json({ ok: true, plaidRevoked: true, accounts });
}
