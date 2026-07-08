/**
 * Plaid Investments — holdings sync.
 *
 * Fires from the HOLDINGS:DEFAULT_UPDATE / HOLDINGS:HISTORICAL_UPDATE
 * webhook. For each holding in `/investments/holdings/get`, upserts an
 * `account_holdings` row keyed by (account_id, plaid_security_id). The
 * symbol + price + value get refreshed on every sync; cost_basis stays
 * NULL (Plaid Investments doesn't expose cost basis at the consumer
 * tier — users can still type it in manually on the holding row).
 *
 * Pricing: $0.18 per connected investment account/month, flat. We can
 * call this as often as needed without per-call cost.
 *
 * Feature flag: `PLAID_INVESTMENTS_ENABLED === "true"` on the consumer
 * worker. When false the sync is a no-op so the webhook handler can
 * stay wired in dev/sandbox without making billable calls.
 *
 * TODO — investment TRANSACTIONS (buys, sells, dividends, fees):
 *   Plaid offers `/investments/transactions/get` + the
 *   `INVESTMENTS_TRANSACTIONS:DEFAULT_UPDATE` webhook as a separate
 *   product ($0.35 per connected account/month). It would land
 *   investment activity in the main `transactions` table tagged as
 *   `type='investment'`. Wiring it up is a v2 — current focus is the
 *   read-only positions view. See CLAUDE.md "Plaid 2026 pricing" table
 *   for cost; gate behind a second flag (`PLAID_INVESTMENTS_TXN_ENABLED`)
 *   so the holdings and transactions products can be toggled
 *   independently.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { logger } from "@/lib/log";

const log = logger.child({ module: "plaid.investments" });
import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { createPlaidClient, callPlaid, classifyPlaidError } from "@/lib/plaid";
import { decryptStoredPlaidAccessToken } from "@/lib/encryption";

interface PlaidItemRow {
  id:                     string;
  user_id:                string;
  item_id:                string;
  access_token_encrypted: string;
}

/**
 * Pull holdings for one Plaid item and upsert into `account_holdings`.
 *
 *   1. Look up the item + its access token.
 *   2. Call /investments/holdings/get → { accounts, holdings, securities }.
 *   3. For each holding: resolve the local account_id (via plaid_account_id),
 *      find the security row, upsert the holding.
 *   4. Stamp `last_synced_at` so the UI can show staleness.
 */
export async function syncInvestmentHoldings(
  plaidItemId: string,
  envArg?:     CompoundEnv,
): Promise<{ added: number; updated: number; skipped: number }> {
  const stats = { added: 0, updated: 0, skipped: 0 };
  const env = envArg ?? (await getEnvAsync());

  if (env.PLAID_INVESTMENTS_ENABLED !== "true") {
    // Feature flag off — webhook still records to webhook_events for
    // audit, but no Plaid call + no billing happens. Flip the flag to
    // start syncing.
    return stats;
  }

  // 1. Load item + token.
  // `disconnected` is TERMINAL (2026-06-22 disconnect fix) — Plaid keeps
  // delivering already-queued HOLDINGS webhooks for minutes after /item/remove
  // (indefinitely if removal failed/returned ITEM_NOT_FOUND), so a removed Item
  // must never sync. Mirrors syncRecurringStreams (recurring.ts).
  const item = await env.DB_CORE
    .prepare(
      `SELECT id, user_id, item_id, access_token_encrypted
       FROM plaid_items WHERE item_id = ? AND status != 'disconnected' LIMIT 1`,
    )
    .bind(plaidItemId)
    .first<PlaidItemRow>();
  if (!item) {
    log.warn("item_not_found", { plaidItemId });
    return stats;
  }

  // Compound Plus gate (2026-06-24) — live investment HOLDINGS are a Plus
  // feature, and each connected investment account bills ~$0.18/mo. A base-tier
  // owner never triggers the billable `/investments/holdings/get` call; the
  // account + its balance still sync via the (cheap) balance product, and the
  // user can add holdings manually or upgrade. Resolved against the item OWNER
  // (household tier inheritance applies inside isPlusTier).
  const { isPlusTier } = await import("@/lib/billing/tier");
  if (!(await isPlusTier(item.user_id, env))) {
    log.info("holdings_sync_skipped_base_tier", { plaidItemId, userId: item.user_id });
    return stats;
  }
  const accessToken = decryptStoredPlaidAccessToken(item.access_token_encrypted);

  // 2. Call Plaid.
  const plaid = createPlaidClient();
  let response;
  try {
    const { data } = await callPlaid(() =>
      plaid.investmentsHoldingsGet({ access_token: accessToken }),
    );
    response = data;
  } catch (err) {
    const info = classifyPlaidError(err);
    // PRODUCT_NOT_READY: Plaid hasn't finished the initial holdings pull
    // yet. Same as Transactions — return empty and wait for the next
    // webhook.
    if (info.errorCode === "PRODUCT_NOT_READY") {
      log.info("not_ready", { plaidItemId });
      return stats;
    }
    throw err;
  }

  // 3. Build lookups.
  const accountIdByPlaidId = new Map<string, string>();
  {
    const plaidAccountIds = response.accounts.map((a) => a.account_id);
    if (plaidAccountIds.length === 0) return stats;
    const ph = plaidAccountIds.map(() => "?").join(",");
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT id, plaid_account_id FROM accounts
         WHERE user_id = ? AND plaid_account_id IN (${ph})`,
      )
      .bind(item.user_id, ...plaidAccountIds)
      .all<{ id: string; plaid_account_id: string }>();
    for (const r of results ?? []) {
      accountIdByPlaidId.set(r.plaid_account_id, r.id);
    }
  }

  // Plaid returns `securities` and `holdings` as separate arrays joined
  // on `security_id`. Build a security lookup so each holding row has
  // its ticker + name on hand.
  type Security = {
    security_id:    string;
    ticker_symbol:  string | null;
    name:           string | null;
    type:           string | null;
  };
  const securityById = new Map<string, Security>();
  for (const s of response.securities) {
    securityById.set(s.security_id, {
      security_id:   s.security_id,
      ticker_symbol: s.ticker_symbol ?? null,
      name:          s.name ?? null,
      type:          s.type ?? null,
    });
  }

  const now = new Date().toISOString();

  // Ledger seam — account_holdings reads/writes target the item owner's ledger.
  const ledger = ledgerForUser(item.user_id, env);

  // household_id is identical for every new row under this item — resolve it
  // ONCE instead of re-importing + re-querying per new holding (was inside the
  // loop).
  const { householdId } = await import("@/lib/household").then((m) =>
    m.getHouseholdKey(item.user_id, env),
  );

  // Prefetch existing Plaid-sourced rows for this item's accounts in ONE query,
  // keyed by (account_id, plaid_security_id) — replaces the per-holding SELECT.
  // We match on security_id (stable) not symbol (can change on ticker renames).
  const accountIds = [...new Set(accountIdByPlaidId.values())];
  const existingByKey = new Map<string, string>();
  if (accountIds.length > 0) {
    const ph = accountIds.map(() => "?").join(",");
    const { results } = await ledger
      .prepare(
        `SELECT id, account_id, plaid_security_id FROM account_holdings
         WHERE account_id IN (${ph}) AND plaid_security_id IS NOT NULL`,
      )
      .bind(...accountIds)
      .all<{ id: string; account_id: string; plaid_security_id: string }>();
    for (const r of results ?? []) {
      existingByKey.set(`${r.account_id}|${r.plaid_security_id}`, r.id);
    }
  }

  // 4. Upsert each holding — collect statements then run them in one batch.
  const writes: D1PreparedStatement[] = [];
  for (const h of response.holdings) {
    const accountId = accountIdByPlaidId.get(h.account_id);
    if (!accountId) { stats.skipped++; continue; }

    const sec = securityById.get(h.security_id);
    if (!sec) { stats.skipped++; continue; }

    // Symbol may be null for cash positions or obscure securities. Fall
    // back to security name when we have it, then security_id as a last
    // resort. NEVER skip — a cash position with $50,000 still matters.
    const symbol = (sec.ticker_symbol ?? sec.name ?? sec.security_id).toUpperCase().slice(0, 50);

    // Plaid's `quantity` can be 0 (closed position carried over). Filter
    // these out so the UI doesn't show empty rows; future syncs will
    // re-create the row if the user opens a new position.
    if (!h.quantity || h.quantity <= 0) { stats.skipped++; continue; }

    const priceCents = h.institution_price != null
      ? Math.round(h.institution_price * 100)
      : null;
    const valueCents = h.institution_value != null
      ? Math.round(h.institution_value * 100)
      : null;

    const existingId = existingByKey.get(`${accountId}|${h.security_id}`);
    if (existingId) {
      writes.push(
        ledger
          .prepare(
            `UPDATE account_holdings SET
               symbol                   = ?,
               shares                   = ?,
               institution_price_cents  = ?,
               institution_value_cents  = ?,
               last_synced_at           = ?,
               updated_at               = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE id = ?`,
          )
          .bind(symbol, h.quantity, priceCents, valueCents, now, existingId),
      );
      stats.updated++;
    } else {
      // ON CONFLICT(account_id, symbol) still covers the rare ticker-rename
      // edge where a symbol row exists with a different/null security_id.
      writes.push(
        ledger
          .prepare(
            `INSERT INTO account_holdings
               (id, user_id, household_id, account_id, symbol, shares,
                source, plaid_security_id,
                institution_price_cents, institution_value_cents,
                last_synced_at)
             VALUES (?, ?, ?, ?, ?, ?, 'plaid', ?, ?, ?, ?)
             ON CONFLICT(account_id, symbol) DO UPDATE SET
               shares                   = excluded.shares,
               source                   = 'plaid',
               plaid_security_id        = excluded.plaid_security_id,
               institution_price_cents  = excluded.institution_price_cents,
               institution_value_cents  = excluded.institution_value_cents,
               last_synced_at           = excluded.last_synced_at,
               updated_at               = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
          )
          .bind(
            crypto.randomUUID(),
            item.user_id,
            householdId,
            accountId,
            symbol,
            h.quantity,
            h.security_id,
            priceCents,
            valueCents,
            now,
          ),
      );
      stats.added++;
    }
  }
  if (writes.length > 0) await ledger.batch(writes);

  // Stamp the item as synced so the admin dashboard reflects fresh data.
  // Carry the same `status != 'disconnected'` guard so a terminal Item is
  // never re-stamped as freshly synced (matches the load guard above).
  await env.DB_CORE
    .prepare(
      `UPDATE plaid_items SET
         last_synced_at = ?,
         updated_at     = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE item_id = ? AND status != 'disconnected'`,
    )
    .bind(now, plaidItemId)
    .run();

  return stats;
}
