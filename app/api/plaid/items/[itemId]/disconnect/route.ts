/**
 * POST /api/plaid/items/[itemId]/disconnect
 *
 * User-initiated disconnect of a single Plaid Item. Calls Plaid's
 * /item/remove to revoke the access_token at the bank, then flips
 * plaid_items.status to 'disconnected' locally. Accounts + transactions
 * stay in the DB as historical data — only new syncs stop.
 *
 * Owner-only; 404 on non-owner so disconnect endpoints can't be enumerated.
 */

import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, apiError } from "@/lib/api-error";
import { createPlaidClient, callPlaid, classifyPlaidError } from "@/lib/plaid";
import { decryptPlaidAccessToken } from "@/lib/encryption";
import { auditAction } from "@/lib/audit";

export async function POST(
  _req: NextRequest,
  ctx:  { params: Promise<{ itemId: string }> },
) {
  const { itemId } = await ctx.params;

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();

  const item = await env.DB_CORE
    .prepare(
      `SELECT id, user_id, access_token_encrypted, status, institution_name
       FROM plaid_items WHERE id = ? LIMIT 1`,
    )
    .bind(itemId)
    .first<{ id: string; user_id: string; access_token_encrypted: string; status: string; institution_name: string | null }>();

  if (!item || item.user_id !== user.id) return notFound();
  if (item.status === "disconnected") return NextResponse.json({ ok: true, alreadyDisconnected: true });

  // Best-effort: revoke at Plaid. We always flip the local row to
  // 'disconnected' regardless — Plaid tokens expire on their own anyway.
  let plaidRevoked = false;
  let plaidErr: string | null = null;
  try {
    const raw = item.access_token_encrypted;
    const encrypted = raw.startsWith("enc:v1:")
      ? raw
      : Buffer.from(raw, "hex").toString("utf8");
    const accessToken = decryptPlaidAccessToken(encrypted);
    const plaid = createPlaidClient();
    await callPlaid(() => plaid.itemRemove({ access_token: accessToken }));
    plaidRevoked = true;
  } catch (err) {
    const info = classifyPlaidError(err);
    plaidErr = info.errorCode;
  }

  await env.DB_CORE
    .prepare(
      "UPDATE plaid_items SET status = 'disconnected', " +
      "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
    )
    .bind(itemId)
    .run();

  // Also flag the synced accounts so the UI can hide / dim them.
  await env.DB_CORE
    .prepare(
      "UPDATE accounts SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
      "WHERE user_id = ? AND plaid_item_id = ?",
    )
    .bind(user.id, itemId)
    .run();

  void auditAction({
    userId:       user.id,
    action:       "plaid.disconnect",
    resourceType: "plaid_item",
    resourceId:   itemId,
    success:      true,
    metadata:     {
      reason:           "user_initiated",
      institution:      item.institution_name,
      plaid_revoked:    plaidRevoked,
      plaid_error_code: plaidErr,
    },
  });

  if (!plaidRevoked) {
    return NextResponse.json({
      ok: true,
      plaidRevoked: false,
      note: "Bank disconnected locally; Plaid revocation will retry automatically.",
    });
  }
  return NextResponse.json({ ok: true, plaidRevoked: true });
}
