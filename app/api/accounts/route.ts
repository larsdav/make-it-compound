/**
 * GET  /api/accounts — list the caller's accounts (D1 cache only).
 * POST /api/accounts — create a manual account (mobile parity for the
 *                      `createAccount` Server Action in app/(app)/actions.ts).
 *
 * Reads from D1 only — never calls Plaid synchronously. Refresh is a
 * separate explicit action via /api/plaid/refresh-balance.
 *
 * The POST handler shares SQL with the `createAccount` Server Action via
 * `lib/mutations/accounts.dbCreateAccount`. Both paths converge on
 * `lib/accounts-cache.invalidateAccountsForUser` for cache invalidation.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { decryptAccountMask, decryptHomeValueAddress, encryptHomeValueAddress, isEncrypted } from "@/lib/encryption";
import { TAX_TREATMENTS } from "@/schemas/domain/account";
import { invalidateAccountsForUser } from "@/lib/accounts-cache";
import { auditAction } from "@/lib/audit";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";
import type { AccountsResponse } from "@/schemas/api/responses";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbCreateAccount } from "@/lib/mutations";

const log = logger.child({ module: "api.accounts" });

// Decrypt a property's stored address; a malformed row must never fail the
// whole list response, so fall back to null. decrypt() does NOT throw for the
// home_value_address domain — on failure it returns the stored ciphertext —
// so the isEncrypted check (not the try/catch) is what actually hides a
// failed decrypt instead of leaking `enc:v1:…` into the address field.
function safeAddress(enc: string | null): string | null {
  if (!enc) return null;
  try {
    const addr = decryptHomeValueAddress(enc);
    return isEncrypted(addr) ? null : addr;
  } catch { return null; }
}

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
  item_last_synced_at: string | null;
  plaid_item_id:       string | null;
  is_manual:           number;
  created_at:          string;
  home_value_address_encrypted: string | null;
  tax_treatment:       string | null;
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
        `SELECT a.id, a.name, a.mask, a.type, a.subtype, a.institution_name, a.institution_id,
                a.current_balance_cents, a.available_balance_cents, a.balance_updated_at,
                a.plaid_item_id, a.is_manual, a.created_at,
                a.home_value_address_encrypted, a.tax_treatment,
                pi.last_synced_at AS item_last_synced_at
         FROM accounts a
         LEFT JOIN plaid_items pi ON pi.id = a.plaid_item_id
         WHERE a.user_id = ?
           AND (
             a.plaid_item_id IS NULL
             OR pi.status IS NULL
             OR pi.status != 'disconnected'
           )
         ORDER BY a.institution_name, a.name`,
      )
      .bind(user.id)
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
      lastSyncedAt:          a.item_last_synced_at,
      plaidItemId:           a.plaid_item_id,
      isManual:              a.is_manual === 1,
      createdAt:             a.created_at,
      address:               safeAddress(a.home_value_address_encrypted),
      taxTreatment:          a.tax_treatment,
    })),
  } satisfies AccountsResponse;
  return jsonPrivate(body);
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
  address:           z.string().max(250).optional().default(""),
  // Tax bucket (0143): '' clears to NULL, omitted leaves the column untouched.
  taxTreatment:      z.union([z.enum(TAX_TREATMENTS), z.literal("")]).optional(),
});

/** '' → clear (NULL); undefined → leave untouched. Mirrors the Server Action. */
function taxTreatmentFor(v: string | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  return v === "" ? null : v;
}

/** Property accounts store an editable address; everything else leaves the
 *  column untouched (`undefined`). Mirrors resolveAddressEncrypted in the
 *  createAccount/updateAccount Server Actions. */
function addressEncryptedFor(type: string, subtype: string, address: string): string | null | undefined {
  if (!(type === "other" && subtype === "property")) return undefined;
  const trimmed = address.trim();
  return trimmed ? encryptHomeValueAddress(trimmed) : null;
}

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const parsed = createSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return badRequest("Invalid input", parsed.error.issues);

  const env  = await getEnvAsync();
  const input = parsed.data;
  const core  = openWriteSession(env.DB_CORE);

  let id: string;
  try {
    id = await dbCreateAccount(core, user.id, {
      name:                 input.name,
      institutionName:      input.institutionName,
      mask:                 input.mask,
      type:                 input.type,
      subtype:              input.subtype,
      currentBalanceCents:  Math.round(parseFloat(input.currentBalance || "0") * 100),
      availableBalanceCents: input.availableBalance ? Math.round(parseFloat(input.availableBalance) * 100) : null,
      addressEncrypted:     addressEncryptedFor(input.type, input.subtype, input.address),
      taxTreatment:         taxTreatmentFor(input.taxTreatment),
    });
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
  await flushBookmark(core);

  return NextResponse.json({ id }, { status: 201 });
}
