/**
 * GET  /api/accounts — list the caller's accounts (D1 cache only).
 * POST /api/accounts — create a manual account (mobile parity for the
 *                      `createAccount` Server Action in app/(app)/actions.ts).
 *
 * Reads from D1 only — never calls Plaid synchronously. Refresh is a
 * separate explicit action via /api/plaid/refresh-balance.
 *
 * The POST handler duplicates the SQL + zod shape from
 * `app/(app)/actions.ts:createAccount` so that the mobile client can hit
 * a REST endpoint while the web app keeps using the Server Action. The
 * two paths converge on `lib/accounts-cache.invalidateAccountsForUser`
 * for cache invalidation. If you change one, change the other — there's
 * a TODO to extract a shared helper in the actions file once the mobile
 * surface stabilises.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { decryptAccountMask, encryptAccountMask } from "@/lib/encryption";
import { invalidateAccountsForUser } from "@/lib/accounts-cache";
import { auditAction } from "@/lib/audit";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import type { AccountsResponse } from "@/schemas/api/responses";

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
        // Hide accounts whose Plaid Item is disconnected — when the user
        // removes a bank we keep the rows for historical transactions but
        // they shouldn't surface on the live accounts list or net-worth
        // math. Manual accounts (plaid_item_id IS NULL) are always shown.
        // Mirrors the web accounts page (app/(app)/app/accounts/page.tsx).
        `SELECT id, name, mask, type, subtype, institution_name, institution_id,
                current_balance_cents, available_balance_cents, balance_updated_at,
                plaid_item_id, is_manual, created_at
         FROM accounts
         WHERE user_id = ?
           AND (
             plaid_item_id IS NULL
             OR plaid_item_id NOT IN (
               SELECT id FROM plaid_items
               WHERE user_id = ? AND status = 'disconnected'
             )
           )
         ORDER BY institution_name, name`,
      )
      .bind(user.id, user.id)
      .all<AccountRow>();
    rows = res.results ?? [];
  } catch (err) {
    log.error("query_failed", { userId: user.id, err });
    return serverError();
  }

  const body = {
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
  } satisfies AccountsResponse;
  return NextResponse.json(body);
}

// Same shape as the Server Action's accountSchema. Keep in sync.
const createSchema = z.object({
  name:              z.string().min(1).max(100),
  institutionName:   z.string().max(100).optional().default(""),
  mask:              z.string().max(10).optional().default(""),
  type:              z.string().max(50),
  subtype:           z.string().max(50),
  currentBalance:    z.string().regex(/^-?\d*\.?\d{0,2}$/),
  availableBalance:  z.string().regex(/^-?\d*\.?\d{0,2}$/).optional().default(""),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const parsed = createSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return badRequest("Invalid input", parsed.error.issues);

  const env = await getEnvAsync();
  const input = parsed.data;
  const id    = crypto.randomUUID();

  try {
    await env.DB_CORE
      .prepare(
        `INSERT INTO accounts
           (id, user_id, name, institution_name, mask, type, subtype,
            current_balance_cents, available_balance_cents, is_manual)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      )
      .bind(
        id,
        user.id,
        input.name,
        input.institutionName || null,
        input.mask ? encryptAccountMask(input.mask) : null,
        input.type,
        input.subtype,
        Math.round(parseFloat(input.currentBalance || "0") * 100),
        input.availableBalance ? Math.round(parseFloat(input.availableBalance) * 100) : null,
      )
      .run();
  } catch (err) {
    log.error("insert_failed", { userId: user.id, err });
    return serverError();
  }

  void auditAction({
    userId:       user.id,
    action:       "account.create",
    resourceType: "account",
    resourceId:   id,
    success:      true,
  });
  await invalidateAccountsForUser(user.id, env);

  return NextResponse.json({ id }, { status: 201 });
}
