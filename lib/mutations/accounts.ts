/**
 * Shared SQL helpers for account mutations.
 *
 * Accepts any D1Queryable (D1Database or D1DatabaseSession) so the same
 * SQL is used whether the caller is a Server Action (session) or an API
 * route (also session). String-to-cents conversion and Zod validation stay
 * in the caller; these helpers operate on already-validated, already-converted values.
 */

import type { D1Queryable } from "@/lib/db/server-session";
import { encryptAccountMask } from "@/lib/encryption";

export interface AccountData {
  name: string;
  institutionName: string;
  mask: string;
  type: string;
  subtype: string;
  currentBalanceCents: number;
  availableBalanceCents: number | null;
  /**
   * Already-encrypted property street address (a plain, user-editable
   * attribute of a manual property account — independent of the AVM link, so a
   * home tracked manually still stores/edits its address). The provider's AVM
   * link reuses this column; encryption is `encryptHomeValueAddress` in the
   * caller. `undefined` = leave the column untouched (non-property edits,
   * rename); `null` = clear it; string = set the ciphertext.
   */
  addressEncrypted?: string | null;
  /**
   * Tax bucket (migration 0143, validated against TAX_TREATMENTS in the
   * caller). Same touch rule as addressEncrypted: `undefined` = leave the
   * column alone; `null` = clear to untagged; string = set. Never defaulted
   * here — a wrong bucket silently mis-projects FIRE math for years.
   */
  taxTreatment?: string | null;
}

/**
 * Insert a new manual account. Returns the generated UUID.
 */
export async function dbCreateAccount(
  db: D1Queryable,
  userId: string,
  data: AccountData,
): Promise<string> {
  const id = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO accounts
         (id, user_id, name, institution_name, mask, type, subtype,
          current_balance_cents, available_balance_cents,
          home_value_address_encrypted, tax_treatment, is_manual)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    )
    .bind(
      id,
      userId,
      data.name,
      data.institutionName || null,
      data.mask ? encryptAccountMask(data.mask) : null,
      data.type,
      data.subtype,
      data.currentBalanceCents,
      data.availableBalanceCents,
      data.addressEncrypted ?? null,
      data.taxTreatment ?? null,
    )
    .run();
  return id;
}

/**
 * Rename-only update — leaves balance/type/subtype untouched.
 * Returns the number of rows changed (0 = not found or not owned).
 */
export async function dbRenameAccount(
  db: D1Queryable,
  userId: string,
  id: string,
  name: string,
): Promise<number> {
  const res = await db
    .prepare(
      `UPDATE accounts SET
         name       = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ? AND user_id = ?`,
    )
    .bind(name, id, userId)
    .run();
  return res.meta?.changes ?? 0;
}

/**
 * Full account update (name + balances + type). Manual accounts only.
 * Returns the number of rows changed (0 = not found or not owned).
 */
export async function dbUpdateAccount(
  db: D1Queryable,
  userId: string,
  id: string,
  data: AccountData,
): Promise<number> {
  // Only touch the address column when the caller explicitly provides one
  // (property edits) — a generic non-property update must not wipe it. Same
  // rule for tax_treatment (only the picker sends it).
  const setAddress = data.addressEncrypted !== undefined;
  const setTax     = data.taxTreatment !== undefined;
  const res = await db
    .prepare(
      `UPDATE accounts SET
         name                    = ?,
         institution_name        = ?,
         mask                    = ?,
         type                    = ?,
         subtype                 = ?,
         current_balance_cents   = ?,
         available_balance_cents = ?,${setAddress ? `
         home_value_address_encrypted = ?,` : ""}${setTax ? `
         tax_treatment           = ?,` : ""}
         updated_at              = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ? AND user_id = ?`,
    )
    .bind(
      data.name,
      data.institutionName || null,
      data.mask ? encryptAccountMask(data.mask) : null,
      data.type,
      data.subtype,
      data.currentBalanceCents,
      data.availableBalanceCents,
      ...(setAddress ? [data.addressEncrypted ?? null] : []),
      ...(setTax ? [data.taxTreatment ?? null] : []),
      id,
      userId,
    )
    .run();
  return res.meta?.changes ?? 0;
}

/**
 * Delete an account. Returns the number of rows changed (0 = not found or not owned).
 */
export async function dbDeleteAccount(
  db: D1Queryable,
  userId: string,
  id: string,
): Promise<number> {
  const res = await db
    .prepare("DELETE FROM accounts WHERE id = ? AND user_id = ?")
    .bind(id, userId)
    .run();
  return res.meta?.changes ?? 0;
}

/**
 * Delete every transaction belonging to an account, in the LEDGER db.
 *
 * `accounts` lives in compound-core but `transactions` lives in
 * compound-ledger, and cross-DB FKs are NOT enforced by D1 — so deleting the
 * account row alone orphans its transactions. Callers that delete an account
 * (or remove a Plaid account "with transactions") must run this against the
 * user's ledger session to actually clear the rows. Returns rows changed.
 */
export async function dbDeleteAccountTransactions(
  ledger: D1Queryable,
  userId: string,
  accountId: string,
): Promise<number> {
  const res = await ledger
    .prepare("DELETE FROM transactions WHERE user_id = ? AND account_id = ?")
    .bind(userId, accountId)
    .run();
  return res.meta?.changes ?? 0;
}

/**
 * Convert a previously Plaid-linked account into a frozen MANUAL account:
 * drop the Plaid linkage (plaid_account_id / plaid_item_id) and flip
 * is_manual=1 so the sync path no longer touches it, while the row + its
 * transactions + last-known balance are retained as historical data.
 *
 * Used when a user removes an account from a Plaid connection (via Account
 * Select in update mode) but chooses to KEEP its transactions. Owner-scoped.
 * Returns rows changed.
 */
export async function dbDetachPlaidAccountToManual(
  db: D1Queryable,
  userId: string,
  id: string,
): Promise<number> {
  const res = await db
    .prepare(
      `UPDATE accounts SET
         is_manual        = 1,
         plaid_account_id = NULL,
         plaid_item_id    = NULL,
         updated_at       = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE id = ? AND user_id = ?`,
    )
    .bind(id, userId)
    .run();
  return res.meta?.changes ?? 0;
}
