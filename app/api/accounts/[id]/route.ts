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
 * The SQL is duplicated from the Server Action by design; both paths
 * converge on `invalidateAccountsForUser` for the KV cache bust. TODO:
 * extract a shared helper once the mobile surface stabilises.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { encryptAccountMask } from "@/lib/encryption";
import { invalidateAccountsForUser } from "@/lib/accounts-cache";
import { auditAction } from "@/lib/audit";
import { detectUnauthorizedAccess } from "@/lib/anomaly";
import { unauthorized, badRequest, notFound, serverError } from "@/lib/api-error";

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
      console.error("[api/accounts/:id:PATCH rename] failed:", err instanceof Error ? err.message : err);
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

  let res;
  try {
    res = await env.DB_CORE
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
        input.name,
        input.institutionName || null,
        input.mask ? encryptAccountMask(input.mask) : null,
        input.type,
        input.subtype,
        Math.round(parseFloat(input.currentBalance || "0") * 100),
        input.availableBalance ? Math.round(parseFloat(input.availableBalance) * 100) : null,
        rawId,
        user.id,
      )
      .run();
  } catch (err) {
    console.error("[api/accounts/:id:PATCH] failed:", err instanceof Error ? err.message : err);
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
  });
  await invalidateAccountsForUser(user.id, env);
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
    console.error("[api/accounts/:id:DELETE] failed:", err instanceof Error ? err.message : err);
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
  void auditAction({
    userId:       user.id,
    action:       "account.delete",
    resourceType: "account",
    resourceId:   rawId,
    success:      true,
  });
  await invalidateAccountsForUser(user.id, env);
  return NextResponse.json({ ok: true });
}
