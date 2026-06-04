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
          current_balance_cents, available_balance_cents, is_manual)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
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
  const res = await db
    .prepare(
      `UPDATE accounts SET
         name                    = ?,
         institution_name        = ?,
         mask                    = ?,
         type                    = ?,
         subtype                 = ?,
         current_balance_cents   = ?,
         available_balance_cents = ?,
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
