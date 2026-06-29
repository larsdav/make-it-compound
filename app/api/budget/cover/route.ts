/**
 * POST /api/budget/cover
 *
 * Mobile parity for `coverFromCategory` in app/(app)/actions.ts.
 * Atomically pulls budget from one category to another for a given
 * month and writes a `budget_reallocations` audit row.
 *
 * Body:
 *   {
 *     month:            "YYYY-MM-01",
 *     fromCategoryId:   uuid,
 *     toCategoryId:     uuid,
 *     amountCents:      int >= 1,
 *     note?:            string (<= 200 chars)
 *   }
 *
 * Household-scoped via `getHouseholdKey` + `sharedResourceWhere` —
 * partners on the same household see each other's budget moves.
 *
 * Errors are 4xx with stable codes:
 *   same_category    — from and to must differ
 *   missing_from     — source has no budget this month
 *   missing_to       — destination has no budget this month
 *   insufficient     — source doesn't have enough budgeted
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import { auditAction } from "@/lib/audit";
import { unauthorized, badRequest, apiError, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbCoverFromCategory } from "@/lib/mutations";

const log = logger.child({ module: "api.budget.cover" });

const bodySchema = z.object({
  month:          z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(
    (s) => { const d = new Date(`${s}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; },
    "Not a real calendar date",
  ),
  fromCategoryId: z.string().uuid(),
  toCategoryId:   z.string().uuid(),
  amountCents:    z.number().int().min(1).max(100_000_00),
  note:           z.string().max(200).optional(),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const input = parsed.data;

  if (input.fromCategoryId === input.toCategoryId) {
    return apiError(400, "Source and destination must differ.", { code: "same_category" });
  }

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  const [fromRow, toRow] = await Promise.all([
    core
      .prepare(`SELECT id, amount_cents FROM budgets
                WHERE ${scope.sql} AND category_id = ? AND month = ?
                LIMIT 1`)
      .bind(...scope.binds, input.fromCategoryId, input.month)
      .first<{ id: string; amount_cents: number }>(),
    core
      .prepare(`SELECT id, amount_cents FROM budgets
                WHERE ${scope.sql} AND category_id = ? AND month = ?
                LIMIT 1`)
      .bind(...scope.binds, input.toCategoryId, input.month)
      .first<{ id: string; amount_cents: number }>(),
  ]);

  if (!fromRow) return apiError(400, "Source category has no budget this month.",      { code: "missing_from" });
  if (!toRow)   return apiError(400, "Destination category has no budget this month.", { code: "missing_to" });
  if (fromRow.amount_cents < input.amountCents) {
    return apiError(400, "Source category doesn't have enough budgeted.", { code: "insufficient" });
  }

  const reallocId = crypto.randomUUID();
  try {
    // Single atomic debit+credit via the shared helper — same correctness
    // guarantee as the `coverFromCategory` Server Action (no money created on
    // the concurrent insufficient-funds race). The `amount_cents` pre-check
    // above is a friendly fast-path; this is the authoritative guard.
    const moved = await dbCoverFromCategory(core, fromRow.id, toRow.id, input.amountCents);
    if ("insufficient" in moved) {
      return apiError(400, "Source category doesn't have enough budgeted.", { code: "insufficient" });
    }
  } catch (err) {
    log.error("batch_failed", { err });
    return serverError();
  }

  // Best-effort audit write to compound-audit (budget_reallocations moved
  // there in migration 0021 — same home the web Server Action writes to).
  // If it fails, the budget move already succeeded; log + move on.
  try {
    await env.DB_AUDIT
      .prepare(
        `INSERT INTO budget_reallocations
           (id, user_id, household_id, month, from_category_id, to_category_id, amount_cents, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        reallocId, user.id, householdId, input.month,
        input.fromCategoryId, input.toCategoryId, input.amountCents,
        input.note ?? null,
      )
      .run();
  } catch (err) {
    log.warn("cover.audit_insert_failed", { userId: user.id, month: input.month, err });
  }

  void auditAction({
    userId:       user.id,
    action:       "budget.cover",
    resourceType: "budget",
    success:      true,
    metadata:     {
      month:            input.month,
      from_category_id: input.fromCategoryId,
      to_category_id:   input.toCategoryId,
      amount_cents:     input.amountCents,
    },
  });
  await flushBookmark(core);

  return NextResponse.json({ id: reallocId });
}
