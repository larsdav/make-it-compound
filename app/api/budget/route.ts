/**
 * /api/budget
 *
 *   GET ?month=YYYY-MM-01 — returns all category budgets for the user
 *                          for the given month (defaults to current)
 *   PUT                   — upserts a list of (category_id, month, amountCents)
 *                          tuples in one batch
 *
 * Response GET:
 *   {
 *     month:   "YYYY-MM-01",
 *     budgets: [{ categoryId, amountCents, rolloverCents, spentCents, month }, ...]
 *   }
 *
 * `spentCents` is the category's net spend for the month — transfer-excluded,
 * refunds netted, floored at 0, income categories always 0 — the SAME envelope
 * math as the web budget page and lib/budget/threshold-alerts.ts, so the
 * mobile budget screen can never disagree with the web rows or the push
 * alerts. `rolloverCents` is the persisted carry (envelope = amount + rollover).
 *
 * Request PUT body:
 *   {
 *     items: [{ categoryId, month, amountCents }, ...]
 *   }
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, serverError, forbidden } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import type { BudgetsResponse } from "@/schemas/api/responses";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbUpsertBudgets } from "@/lib/mutations";
import { getBudgetEnvelopes } from "@/lib/budget/envelopes";
import { getHouseholdKey } from "@/lib/household";

const log = logger.child({ module: "api.budget" });

const monthSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function currentMonthIso(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const url = new URL(req.url);
  const monthRaw = url.searchParams.get("month") ?? currentMonthIso();
  if (!monthSchema.safeParse(monthRaw).success) {
    return badRequest("Invalid month — expected YYYY-MM-01");
  }

  try {
    // Envelope math (spend, rollover, prev-month spend) lives in
    // lib/budget/envelopes.ts, shared with the coach client-budget mirror.
    const body: BudgetsResponse = await getBudgetEnvelopes(user.id, monthRaw);
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, month: monthRaw, err });
    return serverError();
  }
}

const putItemSchema = z.object({
  categoryId:  z.string().uuid(),
  month:       monthSchema,
  amountCents: z.number().int().min(0).max(100_000_00),
});
const putBodySchema = z.object({
  items: z.array(putItemSchema).max(200),
});

export async function PUT(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }

  const parsed = putBodySchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const { items } = parsed.data;

  if (items.length === 0) {
    return NextResponse.json({ updated: 0 });
  }

  const env  = await getEnvAsync();

  // Verify every categoryId belongs to the caller (or their household) before
  // writing. D1 bound-param limit is ~90, so chunk if needed (putBodySchema
  // already caps at 200 items, so at most 3 chunks).
  const { householdId } = await getHouseholdKey(user.id, env);
  const categoryIds = [...new Set(items.map((i) => i.categoryId))];
  const CHUNK = 40; // (2 ownership params + ids per chunk) stays well under 90
  let accessibleCount = 0;
  for (let offset = 0; offset < categoryIds.length; offset += CHUNK) {
    const chunk = categoryIds.slice(offset, offset + CHUNK);
    const placeholders = chunk.map(() => "?").join(", ");
    const row = await env.DB_CORE
      .prepare(
        `SELECT COUNT(*) AS cnt FROM categories
         WHERE id IN (${placeholders})
           AND (user_id = ? OR (household_id IS NOT NULL AND household_id = ?))`,
      )
      .bind(...chunk, user.id, householdId ?? null)
      .first<{ cnt: number }>();
    accessibleCount += row?.cnt ?? 0;
  }
  if (accessibleCount !== categoryIds.length) {
    return forbidden("Category not accessible");
  }

  const core = openWriteSession(env.DB_CORE);
  try {
    // Same household-aware writer as the web Server Action — stamps
    // household_id so a partner's mobile save merges into the shared budget
    // instead of creating a shadow household_id IS NULL row.
    const { getHouseholdUserIds } = await import("@/lib/household");
    const householdUserIds = householdId ? await getHouseholdUserIds(user.id, env) : [user.id];
    await dbUpsertBudgets(core, {
      userId: user.id,
      householdId,
      householdUserIds,
      items,
    });
  } catch (err) {
    log.error("put_failed", { userId: user.id, count: items.length, err });
    return serverError();
  }

  void auditAction({
    userId:       user.id,
    action:       "budget.upsert",
    resourceType: "budget",
    success:      true,
    metadata:     { count: items.length },
  });
  await flushBookmark(core);

  return NextResponse.json({ updated: items.length });
}
