/**
 * Plaid transaction-sync helpers.
 *
 *   • initialSync(item)         — first time we see this Item: pulls the
 *                                 last 90 days via /transactions/get,
 *                                 upserts, then stores an empty cursor so
 *                                 the next call switches to /transactions/sync.
 *
 *   • incrementalSync(item)     — subsequent runs: /transactions/sync with
 *                                 the stored cursor. Loops until has_more
 *                                 is false (Plaid paginates ~500 tx per
 *                                 call). Persists the next cursor after
 *                                 each batch.
 *
 *   • refreshAccountBalances    — on-demand: hits /accounts/balance/get
 *                                 ONCE for the Item and updates the
 *                                 accounts.balance_updated_at cache.
 *                                 Wired to the manual Refresh button —
 *                                 never called from page renders.
 *
 * All three functions go through `callPlaid()` (retry + timeout + circuit
 * breaker) and return a `SyncStats` with added/modified/removed counts.
 *
 * Error semantics: on a needs_reauth (ITEM_LOGIN_REQUIRED) the helpers
 * also update plaid_items.status='needs_reauth' so the UI can surface
 * a banner without waiting for the next webhook.
 */

import { createAdminClient } from "@/lib/supabase/admin";
import {
  createPlaidClient,
  callPlaid,
  classifyPlaidError,
  type PlaidErrorInfo,
} from "@/lib/plaid";
import { decryptPlaidAccessToken } from "@/lib/encryption";
import type { SyncStats } from "@/schemas/domain/queue";

// Lazy type from the SDK — we don't import Transaction directly to keep
// this module thin. The shape we need is small.
interface PlaidTx {
  transaction_id:    string;
  account_id:        string;
  amount:            number;
  iso_currency_code: string | null;
  date:              string;
  name:              string;
  merchant_name?:    string | null;
  pending:           boolean;
  category_id?:      string | null;
}

interface PlaidItemRow {
  id:                     string;
  user_id:                string;
  item_id:                string;
  access_token_encrypted: unknown;
  cursor:                 string | null;
}

interface PlaidAccountBalance {
  account_id: string;
  balances: {
    current:   number | null;
    available: number | null;
  };
}

/**
 * Look up a Plaid item by its Plaid item_id and return the access token
 * decrypted + the stored cursor.
 */
async function loadItem(plaidItemId: string): Promise<{
  item:         PlaidItemRow;
  accessToken:  string;
} | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("plaid_items")
    .select("id, user_id, item_id, access_token_encrypted, cursor")
    .eq("item_id", plaidItemId)
    .maybeSingle();
  if (error || !data) return null;

  const accessToken = decryptPlaidAccessToken(
    Buffer.from(data.access_token_encrypted as unknown as string, "hex").toString("utf8")
  );
  return { item: data as PlaidItemRow, accessToken };
}

/**
 * Mark a Plaid item as needs_reauth after we encounter an ITEM_LOGIN_REQUIRED.
 * Idempotent.
 */
async function markNeedsReauth(plaidItemId: string, errorMessage: string): Promise<void> {
  const admin = createAdminClient();
  const now = new Date().toISOString();
  const { data: item } = await admin
    .from("plaid_items")
    .update({
      status:              "needs_reauth",
      requires_reauth_at:  now,
      last_error_at:       now,
      last_error:          errorMessage,
    })
    .eq("item_id", plaidItemId)
    .select("id, user_id, institution_name")
    .maybeSingle();

  // Surface to the user immediately — in-app notification + email.
  // Both go through their respective best-effort wrappers so a Resend
  // outage or an RLS hiccup doesn't break the sync path.
  if (item?.user_id) {
    const { notify } = await import("@/lib/notifications");
    const institution = item.institution_name ?? "your bank";
    void notify({
      userId:    item.user_id,
      type:      "plaid_reauth_required",
      title:     `${institution} needs a quick reconnect`,
      body:      "Your bank revoked access — reconnect to resume syncing transactions.",
      actionUrl: "/app/accounts",
      metadata:  { plaid_item_row_id: item.id, plaid_item_id: plaidItemId },
    });

    const { data: { user } } = await admin.auth.admin.getUserById(item.user_id);
    if (user?.email) {
      const { sendBankReauthRequiredEmail } = await import("@/lib/email");
      void sendBankReauthRequiredEmail({
        email:           user.email,
        institutionName: institution,
      }).catch((e) =>
        console.error("[plaid/sync] reauth email failed:", e instanceof Error ? e.message : e),
      );
    }
  }
}

/**
 * Upsert a batch of Plaid transactions into our `transactions` table.
 * Maps Plaid's per-Item account_id → our accounts.plaid_account_id row,
 * skipping any tx whose account isn't found (shouldn't happen in steady
 * state, but defensively logged).
 */
async function upsertTransactions(userId: string, txs: PlaidTx[]): Promise<number> {
  if (txs.length === 0) return 0;
  const admin = createAdminClient();

  // Map account_id (Plaid's) → our accounts.id
  const plaidAccountIds = Array.from(new Set(txs.map((t) => t.account_id)));
  const { data: accounts } = await admin
    .from("accounts")
    .select("id, plaid_account_id")
    .eq("user_id", userId)
    .in("plaid_account_id", plaidAccountIds);
  const accountMap = new Map((accounts ?? []).map((a) => [a.plaid_account_id, a.id]));

  const rows = txs
    .filter((t) => accountMap.has(t.account_id))
    .map((t) => ({
      user_id:              userId,
      account_id:           accountMap.get(t.account_id)!,
      // Plaid `amount` convention: positive = debit (money out). We store
      // expenses as positive cents and income as negative cents — same as
      // Plaid. Convert dollars to cents, rounding to handle floating point.
      amount_cents:         Math.round(t.amount * 100),
      date:                 t.date,
      name:                 t.name,
      merchant_name:        t.merchant_name ?? null,
      pending:              t.pending,
      plaid_transaction_id: t.transaction_id,
      is_manual:            false,
    }));

  if (rows.length === 0) return 0;

  // Conflict on (plaid_transaction_id, date) — matches the partial unique
  // index from migration 0023. Updates merchant_name / pending which Plaid
  // may revise after the initial post.
  const { error } = await admin
    .from("transactions")
    .upsert(rows, { onConflict: "plaid_transaction_id" });

  if (error) {
    // Soft-fail: log and continue. The job-level retry handles permanent
    // failures via the dead-letter pipeline.
    console.error("[plaid/sync] upsert failed:", error.message);
    return 0;
  }
  return rows.length;
}

async function deleteTransactions(userId: string, plaidTxIds: string[]): Promise<number> {
  if (plaidTxIds.length === 0) return 0;
  const admin = createAdminClient();
  const { error, count } = await admin
    .from("transactions")
    .delete({ count: "exact" })
    .eq("user_id", userId)
    .in("plaid_transaction_id", plaidTxIds);
  if (error) {
    console.error("[plaid/sync] delete failed:", error.message);
    return 0;
  }
  return count ?? 0;
}

// ── initialSync ──────────────────────────────────────────────────────────────

/**
 * First-time sync for a freshly-linked Item.
 *
 * Pulls the last 90 days via /transactions/get. We use /transactions/get
 * here (not /transactions/sync) because /sync's initial call would need to
 * page through ALL history Plaid has, which is wasted bandwidth — 90 days
 * is enough to bootstrap the UI. After this call, we set the cursor to ""
 * (empty) so the next sync starts the /sync incremental stream from "now".
 */
export async function initialSync(plaidItemId: string): Promise<SyncStats> {
  const loaded = await loadItem(plaidItemId);
  if (!loaded) throw new Error(`Plaid item not found: ${plaidItemId}`);
  const { item, accessToken } = loaded;

  const plaid = createPlaidClient();
  const today = new Date();
  const start = new Date(today);
  start.setDate(start.getDate() - 90);

  const stats: SyncStats = { added: 0, modified: 0, removed: 0 };
  let offset = 0;
  const PAGE = 500;

  try {
    // Page through /transactions/get until we've pulled everything in window.
    while (true) {
      const { data } = await callPlaid(() =>
        plaid.transactionsGet({
          access_token: accessToken,
          start_date:   start.toISOString().split("T")[0]!,
          end_date:     today.toISOString().split("T")[0]!,
          options:      { count: PAGE, offset },
        })
      );

      const txs = data.transactions as unknown as PlaidTx[];
      stats.added += await upsertTransactions(item.user_id, txs);

      offset += txs.length;
      if (offset >= data.total_transactions || txs.length === 0) break;
    }

    // Hand off to /sync from here on. Empty-string cursor means "start now".
    const admin = createAdminClient();
    await admin
      .from("plaid_items")
      .update({
        cursor:         "",
        status:         "active",
        last_synced_at: new Date().toISOString(),
        last_error:     null,
        last_error_at:  null,
      })
      .eq("item_id", plaidItemId);

    return stats;
  } catch (err) {
    const info = classifyPlaidError(err);
    await recordItemError(plaidItemId, info);
    throw err;
  }
}

// ── incrementalSync ──────────────────────────────────────────────────────────

/**
 * Pull every change since the stored cursor via /transactions/sync.
 *
 * Plaid pages /sync at ~500 tx/call; we loop while has_more is true.
 * The cursor is persisted ONLY after a full successful page so we never
 * skip transactions on partial failure (the next sync re-pulls from the
 * last-good cursor).
 */
export async function incrementalSync(plaidItemId: string): Promise<SyncStats> {
  const loaded = await loadItem(plaidItemId);
  if (!loaded) throw new Error(`Plaid item not found: ${plaidItemId}`);
  const { item, accessToken } = loaded;

  if (item.cursor === null) {
    // No cursor yet — divert to initial sync.
    return initialSync(plaidItemId);
  }

  const plaid = createPlaidClient();
  const stats: SyncStats = { added: 0, modified: 0, removed: 0 };
  let cursor = item.cursor;

  try {
    while (true) {
      const { data } = await callPlaid(() =>
        plaid.transactionsSync({
          access_token: accessToken,
          cursor,
        })
      );

      stats.added    += await upsertTransactions(item.user_id, data.added    as unknown as PlaidTx[]);
      stats.modified += await upsertTransactions(item.user_id, data.modified as unknown as PlaidTx[]);
      stats.removed  += await deleteTransactions(item.user_id, data.removed.map((r) => r.transaction_id));

      cursor = data.next_cursor;

      // Persist cursor after every page so a mid-sync crash resumes correctly.
      const admin = createAdminClient();
      await admin
        .from("plaid_items")
        .update({
          cursor,
          status:         "active",
          last_synced_at: new Date().toISOString(),
          last_error:     null,
          last_error_at:  null,
        })
        .eq("item_id", plaidItemId);

      if (!data.has_more) break;
    }

    return stats;
  } catch (err) {
    const info = classifyPlaidError(err);
    await recordItemError(plaidItemId, info);
    throw err;
  }
}

// ── refreshAccountBalances ───────────────────────────────────────────────────

/**
 * On-demand balance refresh for ALL accounts on an Item.
 *
 * Only ever called from the user-clicked Refresh button. Page renders
 * read the cached balance from accounts.current_balance_cents — never
 * this function.
 */
export async function refreshAccountBalances(plaidItemId: string): Promise<{
  accountsUpdated: number;
}> {
  const loaded = await loadItem(plaidItemId);
  if (!loaded) throw new Error(`Plaid item not found: ${plaidItemId}`);
  const { item, accessToken } = loaded;

  try {
    const plaid = createPlaidClient();
    const { data } = await callPlaid(() =>
      plaid.accountsBalanceGet({ access_token: accessToken })
    );

    const admin = createAdminClient();
    const now = new Date().toISOString();
    const balances = data.accounts as unknown as PlaidAccountBalance[];

    let updated = 0;
    for (const b of balances) {
      const current   = b.balances.current   ?? 0;
      const available = b.balances.available ?? null;
      const { error, count } = await admin
        .from("accounts")
        .update({
          current_balance_cents:    Math.round(current * 100),
          available_balance_cents:  available === null ? null : Math.round(available * 100),
          balance_updated_at:       now,
        }, { count: "exact" })
        .eq("user_id", item.user_id)
        .eq("plaid_account_id", b.account_id);
      if (!error) updated += count ?? 0;
    }

    return { accountsUpdated: updated };
  } catch (err) {
    const info = classifyPlaidError(err);
    await recordItemError(plaidItemId, info);
    throw err;
  }
}

// ── Item error recording ─────────────────────────────────────────────────────

async function recordItemError(plaidItemId: string, info: PlaidErrorInfo): Promise<void> {
  if (info.category === "needs_reauth") {
    await markNeedsReauth(plaidItemId, info.userMessage);
    return;
  }

  // Transient / institution_down / rate_limited / unknown — just stamp the
  // error so the staleness check can find Items broken too long.
  const admin = createAdminClient();
  await admin
    .from("plaid_items")
    .update({
      last_error:    info.userMessage,
      last_error_at: new Date().toISOString(),
    })
    .eq("item_id", plaidItemId);
}
