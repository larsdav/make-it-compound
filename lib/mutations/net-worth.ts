/**
 * Shared SQL helpers for net-worth snapshot mutations.
 *
 * Accepts any D1Queryable. Validation stays in the caller.
 */

import type { D1Queryable } from "@/lib/db/server-session";

/**
 * Upsert the net-worth snapshot for the current calendar month.
 * The month is computed server-side (UTC) so the client never influences it.
 */
export async function dbUpsertNetWorthSnapshot(
  db: D1Queryable,
  userId: string,
  data: {
    netWorthCents: number;
    assetsCents: number;
    debtsCents: number;
  },
): Promise<string> {
  const now   = new Date();
  const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;

  await db
    .prepare(
      `INSERT INTO net_worth_snapshots
         (id, user_id, month, net_worth_cents, assets_cents, debts_cents)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, month) DO UPDATE SET
         net_worth_cents = excluded.net_worth_cents,
         assets_cents    = excluded.assets_cents,
         debts_cents     = excluded.debts_cents,
         updated_at      = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(crypto.randomUUID(), userId, month, data.netWorthCents, data.assetsCents, data.debtsCents)
    .run();

  return month;
}
