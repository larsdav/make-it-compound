/**
 * GET /api/onboarding/sync-status
 *
 * Polled by the onboarding "Loading…" screen every 3s (max 12 polls / 36s).
 * Returns whether the first Plaid sync has produced transactions yet.
 *   • synced=true means the loading step can advance to "first insight"
 *   • transactionCount is informational — null when sync is still pending
 *
 * Cheap to call: two indexed COUNTs against the user's own rows.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { unauthorized } from "@/lib/api-error";

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();

  // Plaid item present + at least one transaction = first sync landed.
  const [itemRow, txnRow] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT COUNT(*) AS n FROM plaid_items WHERE user_id = ? AND status = 'active'")
      .bind(user.id)
      .first<{ n: number }>(),
    ledgerForUser(user.id, env)
      .prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ?")
      .bind(user.id)
      .first<{ n: number }>(),
  ]);

  const itemCount        = itemRow?.n ?? 0;
  const transactionCount = txnRow?.n ?? 0;
  const synced           = itemCount > 0 && transactionCount > 0;

  return NextResponse.json({
    synced,
    transactionCount: synced ? transactionCount : null,
  });
}
