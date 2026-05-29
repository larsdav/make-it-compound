/**
 * /api/debts/[id]
 *
 *   PATCH  — update a debt (partial)
 *   DELETE — remove a debt
 *
 * All mutations are scoped to the authenticated user. A request from
 * user A targeting user B's debt id silently affects 0 rows → 404.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, notFound, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.debts.id" });
import { auditAction } from "@/lib/audit";

const idSchema = z.string().uuid();

const patchSchema = z.object({
  name:                  z.string().min(1).max(100).optional(),
  type:                  z.string().max(50).optional(),
  balanceCents:          z.number().int().min(0).max(10_000_000_00).optional(),
  originalBalanceCents:  z.number().int().min(0).max(10_000_000_00).optional(),
  aprBasisPoints:        z.number().int().min(0).max(10_000).optional(),
  minPaymentCents:       z.number().int().min(0).max(1_000_000_00).optional(),
  payoffStrategy:        z.enum(["avalanche", "snowball"]).optional(),
  accountId:             z.string().uuid().nullable().optional(),
});

const COLUMN_BY_KEY: Record<keyof z.infer<typeof patchSchema>, string> = {
  name:                  "name",
  type:                  "type",
  balanceCents:          "balance_cents",
  originalBalanceCents:  "original_balance_cents",
  aprBasisPoints:        "apr_basis_points",
  minPaymentCents:       "min_payment_cents",
  payoffStrategy:        "payoff_strategy",
  accountId:             "account_id",
};

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { id } = await params;
  if (!idSchema.safeParse(id).success) return badRequest("Invalid id");

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const entries = Object.entries(parsed.data).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return badRequest("At least one field is required");

  // Same ownership check as POST — accountId can be re-pointed via PATCH
  // and we won't allow a debt to be re-bound to another user's account.
  if (parsed.data.accountId) {
    const env0 = await getEnvAsync();
    const owns = await env0.DB_CORE
      .prepare("SELECT 1 AS ok FROM accounts WHERE id = ? AND user_id = ? LIMIT 1")
      .bind(parsed.data.accountId, user.id)
      .first<{ ok: number }>();
    if (!owns) return badRequest("Account not found");
  }

  const sets: string[] = [];
  const args: unknown[] = [];
  for (const [k, v] of entries) {
    sets.push(`${COLUMN_BY_KEY[k as keyof typeof COLUMN_BY_KEY]} = ?`);
    args.push(v ?? null);
  }
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  args.push(id, user.id);

  const env = await getEnvAsync();
  try {
    const res = await env.DB_CORE
      .prepare(`UPDATE debts SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`)
      .bind(...args)
      .run();
    if ((res.meta?.changes ?? 0) === 0) return notFound("Debt not found");
  } catch (err) {
    log.error("patch_failed", { userId: user.id, debtId: id, err });
    return serverError();
  }

  void auditAction({
    userId: user.id, action: "debt.update", resourceType: "debt", resourceId: id, success: true,
    metadata: { fields: entries.map(([k]) => k) },
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { id } = await params;
  if (!idSchema.safeParse(id).success) return badRequest("Invalid id");

  const env = await getEnvAsync();
  try {
    const res = await env.DB_CORE
      .prepare("DELETE FROM debts WHERE id = ? AND user_id = ?")
      .bind(id, user.id)
      .run();
    if ((res.meta?.changes ?? 0) === 0) return notFound("Debt not found");
  } catch (err) {
    log.error("delete_failed", { userId: user.id, debtId: id, err });
    return serverError();
  }

  void auditAction({
    userId: user.id, action: "debt.delete", resourceType: "debt", resourceId: id, success: true,
  });
  return NextResponse.json({ ok: true });
}
