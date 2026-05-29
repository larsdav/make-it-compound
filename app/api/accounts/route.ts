/**
 * GET /api/accounts
 *
 * Returns the authenticated user's connected accounts with current
 * balances. Reads from D1 only — never calls Plaid synchronously.
 * Refresh is a separate explicit action via /api/plaid/refresh-balance.
 *
 * Response:
 *   {
 *     accounts: Account[]
 *   }
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { decryptAccountMask } from "@/lib/encryption";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.accounts" });

interface AccountRow {
  id:                  string;
  name:                string;
  mask:                string | null;
  type:                string;
  subtype:             string | null;
  institution_name:    string | null;
  institution_id:      string | null;
  current_balance_cents: number;
  available_balance_cents: number | null;
  balance_updated_at:  string | null;
  plaid_item_id:       string | null;
  is_manual:           number;
  created_at:          string;
}

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();

  let rows: AccountRow[];
  try {
    const res = await env.DB_CORE
      .prepare(
        `SELECT id, name, mask, type, subtype, institution_name, institution_id,
                current_balance_cents, available_balance_cents, balance_updated_at,
                plaid_item_id, is_manual, created_at
         FROM accounts
         WHERE user_id = ?
         ORDER BY institution_name, name`,
      )
      .bind(user.id)
      .all<AccountRow>();
    rows = res.results ?? [];
  } catch (err) {
    log.error("query_failed", { userId: user.id, err });
    return serverError();
  }

  return NextResponse.json({
    accounts: rows.map((a) => ({
      id:                    a.id,
      name:                  a.name,
      mask:                  a.mask ? decryptAccountMask(a.mask) : null,
      type:                  a.type,
      subtype:               a.subtype,
      institutionName:       a.institution_name,
      institutionId:         a.institution_id,
      currentBalanceCents:   a.current_balance_cents,
      availableBalanceCents: a.available_balance_cents,
      balanceUpdatedAt:      a.balance_updated_at,
      plaidItemId:           a.plaid_item_id,
      isManual:              a.is_manual === 1,
      createdAt:             a.created_at,
    })),
  });
}
