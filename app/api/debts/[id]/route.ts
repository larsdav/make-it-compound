/**
 * /api/debts/[id]
 *
 *   GET    — debt summary + manual payment history
 *   PATCH  — update a debt (partial)
 *   DELETE — remove a debt
 *
 * Mutations are HOUSEHOLD-scoped (debts are a shared resource, migration
 * 0010): either spouse may edit/delete a shared debt, matching the web
 * updateDebt/deleteDebt actions and the GET above. A request targeting a debt
 * outside the caller's household silently affects 0 rows → 404.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, notFound, serverError } from "@/lib/api-error";
import { getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import { normalizeDebtTreatment } from "@/lib/mutations/debts";
import { resolveDebtBalanceCents } from "@/lib/debts";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.debts.id" });
import { auditAction } from "@/lib/audit";
import type { DebtDetailResponse } from "@/schemas/api/responses";

const idSchema = z.string().uuid();

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { id } = await params;
  if (!idSchema.safeParse(id).success) return badRequest("Invalid id");

  const env = await getEnvAsync();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  const debt = await env.DB_CORE
    .prepare(
      `SELECT d.id, d.user_id, d.household_id, d.name, d.type, d.balance_cents, d.original_balance_cents, d.account_id,
              a.current_balance_cents AS account_balance_cents
       FROM debts d
       LEFT JOIN accounts a ON a.id = d.account_id
       WHERE d.id = ? AND ${scope.sql.replace(/\buser_id\b/g, "d.user_id").replace(/\bhousehold_id\b/g, "d.household_id")} LIMIT 1`,
    )
    .bind(id, ...scope.binds)
    .first<{
      id: string; user_id: string; household_id: string | null;
      name: string; type: string;
      balance_cents: number; original_balance_cents: number;
      account_id: string | null;
      account_balance_cents: number | null;
    }>();

  if (!debt) return notFound("Debt not found");

  // Account-linked debts report the live account balance as the amount owed;
  // balance_cents is only the fallback for manually-tracked debts.
  const balanceCents = resolveDebtBalanceCents({
    accountId:           debt.account_id,
    accountBalanceCents: debt.account_balance_cents,
    balanceCents:        debt.balance_cents,
  });

  // Defense-in-depth: scope payments to the caller's user/household even
  // though debt ownership was already verified above.
  const { results: payments } = await env.DB_CORE
    .prepare(
      `SELECT id, amount_cents, note, paid_at
       FROM debt_payments
       WHERE debt_id = ?
         AND (user_id = ? OR household_id = ?)
       ORDER BY paid_at DESC
       LIMIT 100`,
    )
    .bind(id, debt.user_id, debt.household_id ?? null)
    .all<{ id: string; amount_cents: number; note: string | null; paid_at: string }>();

  const body = {
    id:            debt.id,
    name:          debt.name,
    type:          debt.type,
    balanceCents,
    originalCents: debt.original_balance_cents,
    accountId:     debt.account_id,
    payments:      payments ?? [],
  } satisfies DebtDetailResponse;
  return NextResponse.json(body);
}

const patchSchema = z.object({
  name:                  z.string().min(1).max(100).optional(),
  type:                  z.string().max(50).optional(),
  balanceCents:          z.number().int().min(0).max(10_000_000_00).optional(),
  originalBalanceCents:  z.number().int().min(0).max(10_000_000_00).optional(),
  aprBasisPoints:        z.number().int().min(0).max(10_000).optional(),
  minPaymentCents:       z.number().int().min(1).max(1_000_000_00).optional(),
  payoffStrategy:        z.enum(["avalanche", "snowball"]).optional(),
  accountId:             z.string().uuid().nullable().optional(),
  // Freedom-classification override (migration 0074). "auto"/null = clear
  // the override (stored NULL); mirrors the web updateDebt action's field.
  treatment:             z.enum(["auto", "payoff", "strategic"]).nullable().optional(),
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
  treatment:             "treatment",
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

  // "auto" and null both mean "clear the override" → store NULL (same
  // normalization as the web action + POST).
  const data = { ...parsed.data };
  if (data.treatment !== undefined) data.treatment = normalizeDebtTreatment(data.treatment);

  const entries = Object.entries(data).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return badRequest("At least one field is required");

  const env = await getEnvAsync();

  // Same ownership check as POST — accountId can be re-pointed via PATCH
  // and we won't allow a debt to be re-bound to another user's account.
  // Also snapshot the account's balance while we're here: whenever the patch
  // (re)links an account the snapshot must re-anchor to THAT account's current
  // balance, and an explicit unlink (accountId: null) clears it — mirroring
  // the web updateDebt action and POST. Without this a relink left
  // starting_balance_cents anchored to the previous account's balance.
  let startingBalanceCents: number | null = null;
  if (data.accountId) {
    const owns = await env.DB_CORE
      .prepare("SELECT current_balance_cents FROM accounts WHERE id = ? AND user_id = ? LIMIT 1")
      .bind(data.accountId, user.id)
      .first<{ current_balance_cents: number | null }>();
    if (!owns) return badRequest("Account not found");
    startingBalanceCents = owns.current_balance_cents != null ? Math.abs(owns.current_balance_cents) : null;
  }

  // Household-shared (migration 0010): scope the UPDATE to the household, not
  // the bare creator, so either spouse can edit a shared debt. A `user_id = ?`
  // guard here let a partner SEE the debt via GET but 404 on PATCH.
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  const sets: string[] = [];
  const args: unknown[] = [];
  for (const [k, v] of entries) {
    sets.push(`${COLUMN_BY_KEY[k as keyof typeof COLUMN_BY_KEY]} = ?`);
    args.push(v ?? null);
  }
  if (data.accountId !== undefined) {
    sets.push("starting_balance_cents = ?");
    args.push(startingBalanceCents);
  }
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  args.push(id, ...scope.binds);

  try {
    const res = await env.DB_CORE
      .prepare(`UPDATE debts SET ${sets.join(", ")} WHERE id = ? AND ${scope.sql}`)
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
  // Household-shared (migration 0010): either spouse can delete a shared debt,
  // matching the web deleteDebt action + GET. See the PATCH note above.
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);
  try {
    const res = await env.DB_CORE
      .prepare(`DELETE FROM debts WHERE id = ? AND ${scope.sql}`)
      .bind(id, ...scope.binds)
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
