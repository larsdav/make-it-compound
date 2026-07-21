/**
 * PATCH  /api/accounts/[id] — update a manual account (full or rename-only).
 * DELETE /api/accounts/[id] — delete a manual account.
 *
 * Mobile parity for `updateAccount` / `renameAccount` / `deleteAccount`
 * Server Actions in `app/(app)/actions.ts`. Web continues using those
 * actions; mobile + future SDK consumers hit these REST equivalents.
 *
 * `PATCH` accepts either:
 *   - the full account shape (mirrors `updateAccount`), or
 *   - `{ name }` only (mirrors `renameAccount` — balance/type untouched).
 *
 * SQL shared with Server Actions via `lib/mutations/accounts`. Both paths
 * converge on `invalidateAccountsForUser` for the KV cache bust.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { encryptHomeValueAddress } from "@/lib/encryption";
import { TAX_TREATMENTS } from "@/schemas/domain/account";
import { invalidateAccountsForUser } from "@/lib/accounts-cache";
import { invalidateRecurringCaches } from "@/lib/recurring";
import { auditAction } from "@/lib/audit";
import { detectUnauthorizedAccess } from "@/lib/anomaly";
import { unauthorized, badRequest, notFound, serverError } from "@/lib/api-error";
import { ledgerForUser } from "@/lib/db/ledger";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbDeleteAccountTransactions, dbUpdateAccount } from "@/lib/mutations";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.accounts.id" });

const idSchema = z.string().uuid();

// Full shape — mirrors actions.ts accountSchema (camelCase wire form).
const fullSchema = z.object({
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

// Rename-only shape.
const renameSchema = z.object({
  name: z.string().min(1).max(100),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { id: rawId } = await params;
  if (!idSchema.safeParse(rawId).success) return badRequest("Invalid id");

  const body = await req.json().catch(() => ({}));
  const env  = await getEnvAsync();

  // Decide between rename-only and full update based on the body shape.
  // A body with just `name` is interpreted as a rename — same convention
  // as the Server Actions.
  const keys = Object.keys(body ?? {});
  const isRenameOnly = keys.length === 1 && keys[0] === "name";

  if (isRenameOnly) {
    const parsed = renameSchema.safeParse(body);
    if (!parsed.success) return badRequest("Invalid input", parsed.error.issues);
    const name = parsed.data.name.trim();
    if (!name) return badRequest("Name is required");

    let res;
    try {
      res = await env.DB_CORE
        .prepare(
          `UPDATE accounts SET
             name       = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE id = ? AND user_id = ?`,
        )
        .bind(name, rawId, user.id)
        .run();
    } catch (err) {
      log.error("rename_failed", { accountId: rawId, err });
      return serverError();
    }
    if ((res.meta?.changes ?? 0) === 0) {
      void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: rawId, resourceType: "account" });
      return notFound("Account not found");
    }
    void auditAction({
      userId:       user.id,
      action:       "account.update",
      resourceType: "account",
      resourceId:   rawId,
      success:      true,
      metadata:     { renamed: true },
    });
    await invalidateAccountsForUser(user.id, env);
    return NextResponse.json({ ok: true });
  }

  const parsed = fullSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid input", parsed.error.issues);
  const input = parsed.data;

  // Property accounts carry an editable address; everything else leaves the
  // column untouched. Mirrors resolveAddressEncrypted in the Server Action.
  const addressEncrypted =
    input.type === "other" && input.subtype === "property"
      ? (input.address.trim() ? encryptHomeValueAddress(input.address.trim()) : null)
      : undefined;

  // Shares SQL with the updateAccount Server Action (lib/mutations/accounts).
  const core = openWriteSession(env.DB_CORE);
  let changes: number;
  try {
    changes = await dbUpdateAccount(core, user.id, rawId, {
      name:                  input.name,
      institutionName:       input.institutionName,
      mask:                  input.mask,
      type:                  input.type,
      subtype:               input.subtype,
      currentBalanceCents:   Math.round(parseFloat(input.currentBalance || "0") * 100),
      availableBalanceCents: input.availableBalance ? Math.round(parseFloat(input.availableBalance) * 100) : null,
      addressEncrypted,
      taxTreatment: input.taxTreatment === undefined
        ? undefined
        : (input.taxTreatment === "" ? null : input.taxTreatment),
    });
  } catch (err) {
    log.error("patch_failed", { accountId: rawId, err });
    return serverError();
  }
  if (changes === 0) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: rawId, resourceType: "account" });
    return notFound("Account not found");
  }
  void auditAction({
    userId:       user.id,
    action:       "account.update",
    resourceType: "account",
    resourceId:   rawId,
    success:      true,
  });
  await invalidateAccountsForUser(user.id, env);
  await flushBookmark(core);
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { id: rawId } = await params;
  if (!idSchema.safeParse(rawId).success) return badRequest("Invalid id");

  const env = await getEnvAsync();
  let res;
  try {
    res = await env.DB_CORE
      .prepare("DELETE FROM accounts WHERE id = ? AND user_id = ?")
      .bind(rawId, user.id)
      .run();
  } catch (err) {
    log.error("delete_failed", { accountId: rawId, err });
    void auditAction({
      userId:       user.id,
      action:       "account.delete",
      resourceType: "account",
      resourceId:   rawId,
      success:      false,
    });
    return serverError();
  }
  if ((res.meta?.changes ?? 0) === 0) {
    void detectUnauthorizedAccess({ requestingUserId: user.id, targetResourceId: rawId, resourceType: "account" });
    return notFound("Account not found");
  }
  // Clear the account's transactions in compound-ledger — cross-DB FKs aren't
  // enforced, so the DELETE above (core) doesn't cascade. Best-effort: the
  // account is already gone; a ledger failure leaves orphans but must not 500.
  try {
    await dbDeleteAccountTransactions(
      ledgerForUser(user.id, env) as unknown as Parameters<typeof dbDeleteAccountTransactions>[0],
      user.id,
      rawId,
    );
  } catch (err) {
    log.error("delete_account_transactions_failed", { accountId: rawId, err });
  }
  void auditAction({
    userId:       user.id,
    action:       "account.delete",
    resourceType: "account",
    resourceId:   rawId,
    success:      true,
  });
  await invalidateAccountsForUser(user.id, env);
  // The transaction purge above means the dashboard-agg + wealth caches would
  // otherwise keep counting the deleted account's transactions.
  await invalidateRecurringCaches(user.id, env);
  return NextResponse.json({ ok: true });
}
