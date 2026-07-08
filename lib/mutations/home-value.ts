/**
 * Shared SQL helpers for the home-value (AVM) integration.
 *
 * Used by both the Server Actions and the REST mirrors so the two clients stay
 * in sync. The provider call (lib/home-value) happens in the caller; these
 * helpers persist the already-fetched estimate. All money is integer cents.
 *
 * Ownership: every helper is scoped to the account OWNER's user_id and asserts
 * the row is a manual property account before touching it — a Plaid-linked or
 * non-property account can never gain a home-value link.
 */

import type { D1Queryable } from "@/lib/db/server-session";
import { encryptHomeValueAddress, decryptHomeValueAddress, isEncrypted } from "@/lib/encryption";
import type { HomeValueEstimate } from "@/lib/home-value";

export type HomeValueEstimateSource = "initial" | "auto" | "manual_refresh";

/** A property account's current home-value linkage state. */
export interface HomeValueLinkRow {
  accountId: string;
  provider: string | null;
  providerRef: string | null;
  autoSync: boolean;
  isManualOverride: boolean;
  lastSyncedAt: string | null;
  currentBalanceCents: number;
}

/**
 * Load the home-value linkage for one account the user owns, but ONLY if it is
 * a manual property account. Returns null when the account doesn't exist, isn't
 * owned by the user, is Plaid-linked, or isn't subtype='property'.
 */
export async function dbGetHomeValueLink(
  db: D1Queryable,
  userId: string,
  accountId: string,
): Promise<HomeValueLinkRow | null> {
  const row = await db
    .prepare(
      `SELECT id, home_value_provider, home_value_provider_ref,
              home_value_auto_sync, home_value_is_manual_override,
              home_value_last_synced_at, current_balance_cents
         FROM accounts
        WHERE id = ? AND user_id = ?
          AND is_manual = 1 AND type = 'other' AND subtype = 'property'`,
    )
    .bind(accountId, userId)
    .first<{
      id: string;
      home_value_provider: string | null;
      home_value_provider_ref: string | null;
      home_value_auto_sync: number;
      home_value_is_manual_override: number;
      home_value_last_synced_at: string | null;
      current_balance_cents: number;
    }>();
  if (!row) return null;
  return {
    accountId: row.id,
    provider: row.home_value_provider,
    providerRef: row.home_value_provider_ref,
    autoSync: row.home_value_auto_sync === 1,
    isManualOverride: row.home_value_is_manual_override === 1,
    lastSyncedAt: row.home_value_last_synced_at,
    currentBalanceCents: row.current_balance_cents,
  };
}

/**
 * Decrypt and return the stored address for a linked property the user owns, or
 * null when not linked / not eligible. Used by the manual-refresh path, which
 * must re-send the address to the provider.
 */
export async function dbGetHomeValueAddress(
  db: D1Queryable,
  userId: string,
  accountId: string,
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT home_value_address_encrypted
         FROM accounts
        WHERE id = ? AND user_id = ?
          AND is_manual = 1 AND type = 'other' AND subtype = 'property'
          AND home_value_address_encrypted IS NOT NULL`,
    )
    .bind(accountId, userId)
    .first<{ home_value_address_encrypted: string }>();
  if (!row?.home_value_address_encrypted) return null;
  const address = decryptHomeValueAddress(row.home_value_address_encrypted);
  // A decrypt failure for this non-sensitive domain does NOT throw — decrypt()
  // returns the raw `enc:v<N>:…` ciphertext unchanged (wrong key after a botched
  // rotation, or corrupt/tampered data). Hide the address rather than leaking
  // gibberish or re-sending ciphertext to the AVM provider; every caller already
  // treats null as "not linked / unavailable".
  if (isEncrypted(address)) return null;
  return address;
}

/**
 * Insert an append-only estimate row. The provider value is the source of truth
 * for history; never UPDATE an existing row. Returns the generated id.
 */
export async function dbInsertHomeValueEstimate(
  db: D1Queryable,
  userId: string,
  accountId: string,
  estimate: HomeValueEstimate,
  provider: string,
  source: HomeValueEstimateSource,
): Promise<string> {
  const id = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO home_value_estimates
         (id, account_id, user_id, provider, value_cents, range_low_cents,
          range_high_cents, confidence, as_of, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      accountId,
      userId,
      provider,
      estimate.valueCents,
      estimate.rangeLowCents,
      estimate.rangeHighCents,
      estimate.confidence,
      estimate.asOf,
      source,
    )
    .run();
  return id;
}

/**
 * Link an address + record the first estimate + update the account balance, in
 * one batch. Enables auto-sync and clears any prior manual-override flag (the
 * user is opting into automated valuation). Owner + property guard is enforced
 * by the WHERE clause on the UPDATE (mirrors dbGetHomeValueLink). Returns rows
 * changed on the accounts UPDATE (0 = not an eligible account).
 */
export async function dbLinkHomeValue(
  db: D1Queryable,
  userId: string,
  accountId: string,
  address: string,
  estimate: HomeValueEstimate,
  provider: string,
): Promise<number> {
  const estimateId = crypto.randomUUID();
  const stmts = [
    db
      .prepare(
        `UPDATE accounts SET
           home_value_address_encrypted = ?,
           home_value_provider          = ?,
           home_value_provider_ref      = ?,
           home_value_auto_sync         = 1,
           home_value_is_manual_override = 0,
           home_value_last_synced_at    = ?,
           current_balance_cents        = ?,
           balance_updated_at           = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
           updated_at                   = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND user_id = ?
           AND is_manual = 1 AND type = 'other' AND subtype = 'property'`,
      )
      .bind(
        encryptHomeValueAddress(address),
        provider,
        estimate.providerRef,
        estimate.asOf,
        estimate.valueCents,
        accountId,
        userId,
      ),
    db
      .prepare(
        `INSERT INTO home_value_estimates
           (id, account_id, user_id, provider, value_cents, range_low_cents,
            range_high_cents, confidence, as_of, source)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'initial'
          WHERE EXISTS (
            SELECT 1 FROM accounts
             WHERE id = ? AND user_id = ?
               AND is_manual = 1 AND type = 'other' AND subtype = 'property')`,
      )
      .bind(
        estimateId,
        accountId,
        userId,
        provider,
        estimate.valueCents,
        estimate.rangeLowCents,
        estimate.rangeHighCents,
        estimate.confidence,
        estimate.asOf,
        accountId,
        userId,
      ),
  ];
  const [updateRes] = await db.batch(stmts);
  return updateRes?.meta?.changes ?? 0;
}

/**
 * Apply a fresh estimate to an already-linked account: record the history row
 * and, UNLESS the user has manually overridden the value, update the balance.
 * Returns true when the balance was updated, false when skipped due to an
 * active manual override (an estimate row is still recorded either way).
 */
export async function dbApplyHomeValueRefresh(
  db: D1Queryable,
  userId: string,
  accountId: string,
  estimate: HomeValueEstimate,
  provider: string,
  source: HomeValueEstimateSource,
): Promise<boolean> {
  const link = await dbGetHomeValueLink(db, userId, accountId);
  if (!link) return false;

  await dbInsertHomeValueEstimate(db, userId, accountId, estimate, provider, source);
  if (link.isManualOverride) return false;

  await db
    .prepare(
      `UPDATE accounts SET
         home_value_provider_ref   = ?,
         home_value_last_synced_at = ?,
         current_balance_cents     = ?,
         balance_updated_at        = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
         updated_at                = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ? AND user_id = ?
         AND home_value_is_manual_override = 0`,
    )
    .bind(estimate.providerRef, estimate.asOf, estimate.valueCents, accountId, userId)
    .run();
  return true;
}

/**
 * Toggle auto-sync on/off for a linked property. Disabling does NOT clear the
 * address or history — the user can re-enable later. Returns rows changed.
 */
export async function dbSetHomeValueAutoSync(
  db: D1Queryable,
  userId: string,
  accountId: string,
  enabled: boolean,
): Promise<number> {
  const res = await db
    .prepare(
      `UPDATE accounts SET
         home_value_auto_sync = ?,
         updated_at           = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ? AND user_id = ?
         AND home_value_provider IS NOT NULL`,
    )
    .bind(enabled ? 1 : 0, accountId, userId)
    .run();
  return res.meta?.changes ?? 0;
}

/**
 * Set/clear the manual-override flag. When set, the refresh cron records new
 * estimates for history but never writes them to the balance — the user's
 * hand-entered value stands until they clear the override. Only meaningful on a
 * linked account. Returns rows changed.
 */
export async function dbSetHomeValueManualOverride(
  db: D1Queryable,
  userId: string,
  accountId: string,
  override: boolean,
): Promise<number> {
  const res = await db
    .prepare(
      `UPDATE accounts SET
         home_value_is_manual_override = ?,
         updated_at                    = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ? AND user_id = ?
         AND home_value_provider IS NOT NULL`,
    )
    .bind(override ? 1 : 0, accountId, userId)
    .run();
  return res.meta?.changes ?? 0;
}

/**
 * Latest recorded estimate for an account (owner-scoped), or null. Used by the
 * status read so clients can render the range + as-of next to the value.
 */
export async function dbGetLatestHomeValueEstimate(
  db: D1Queryable,
  userId: string,
  accountId: string,
): Promise<{
  valueCents: number;
  rangeLowCents: number | null;
  rangeHighCents: number | null;
  confidence: number | null;
  asOf: string;
  provider: string;
} | null> {
  const row = await db
    .prepare(
      `SELECT provider, value_cents, range_low_cents, range_high_cents,
              confidence, as_of
         FROM home_value_estimates
        WHERE account_id = ? AND user_id = ?
        ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(accountId, userId)
    .first<{
      provider: string;
      value_cents: number;
      range_low_cents: number | null;
      range_high_cents: number | null;
      confidence: number | null;
      as_of: string;
    }>();
  if (!row) return null;
  return {
    valueCents: row.value_cents,
    rangeLowCents: row.range_low_cents,
    rangeHighCents: row.range_high_cents,
    confidence: row.confidence,
    asOf: row.as_of,
    provider: row.provider,
  };
}

/**
 * Detach the home-value link entirely: clear address/provider/sync state. The
 * account reverts to a plain manual property whose balance the user maintains.
 * History rows are retained (an account-scoped record, harmless). Returns rows
 * changed.
 */
export async function dbDetachHomeValue(
  db: D1Queryable,
  userId: string,
  accountId: string,
): Promise<number> {
  const res = await db
    .prepare(
      `UPDATE accounts SET
         home_value_address_encrypted = NULL,
         home_value_provider          = NULL,
         home_value_provider_ref      = NULL,
         home_value_auto_sync         = 0,
         home_value_is_manual_override = 0,
         home_value_last_synced_at    = NULL,
         updated_at                   = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ? AND user_id = ?
         AND home_value_provider IS NOT NULL`,
    )
    .bind(accountId, userId)
    .run();
  return res.meta?.changes ?? 0;
}
