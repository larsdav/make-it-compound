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
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import type { BudgetsResponse } from "@/schemas/api/responses";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import {
  getHouseholdKey,
  getHouseholdReadScope,
  householdScopeSql,
  sharedResourceWhere,
} from "@/lib/household";
import { ledgerForUser } from "@/lib/db/ledger";
import { getTransferCategoryIds, transferExclusionClause } from "@/lib/categories/system";
import { getCategoriesForScope } from "@/lib/categories-cache";

const log = logger.child({ module: "api.budget" });

const monthSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function currentMonthIso(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

interface BudgetRow {
  category_id:    string;
  month:          string;
  amount_cents:   number;
  rollover_cents: number | null;
}

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const url = new URL(req.url);
  const monthRaw = url.searchParams.get("month") ?? currentMonthIso();
  if (!monthSchema.safeParse(monthRaw).success) {
    return badRequest("Invalid month — expected YYYY-MM-01");
  }

  const env = await getEnvAsync();
  try {
    const { householdId } = await getHouseholdKey(user.id, env);
    const scope = sharedResourceWhere(householdId, user.id);

    // Month spend window for spentCents: monthRaw is YYYY-MM-01.
    const [yearStr, monthStr] = monthRaw.split("-") as [string, string];
    const lastDay = new Date(Number(yearStr), Number(monthStr), 0).getDate();
    const monthEnd = `${yearStr}-${monthStr}-${String(lastDay).padStart(2, "0")}`;

    const [readScope, transferIds] = await Promise.all([
      getHouseholdReadScope(user.id, env),
      getTransferCategoryIds(user.id, env),
    ]);
    const tSc = householdScopeSql(readScope, "user_id");
    const xSc = transferExclusionClause(transferIds);

    const [res, spendRes, categories] = await Promise.all([
      env.DB_CORE
        .prepare(
          `SELECT category_id, month, amount_cents, rollover_cents
           FROM budgets WHERE ${scope.sql} AND month = ?`,
        )
        .bind(...scope.binds, monthRaw)
        .all<BudgetRow>(),
      ledgerForUser(user.id, env)
        .prepare(
          `SELECT category_id, amount_cents FROM transactions
           WHERE ${tSc.whereClause} AND date >= ? AND date <= ?${xSc.sql}`,
        )
        .bind(...tSc.binds, monthRaw, monthEnd, ...xSc.binds)
        .all<{ category_id: string | null; amount_cents: number }>(),
      getCategoriesForScope(readScope.userIds, env),
    ]);

    // Net spend per category — refunds (negative rows) reduce the total;
    // income categories never count. Mirrors lib/budget/threshold-alerts.ts.
    const catById = new Map(categories.map((c) => [c.id, c]));
    const spendByCat = new Map<string, number>();
    for (const row of spendRes.results ?? []) {
      if (!row.category_id) continue;
      if (catById.get(row.category_id)?.is_income) continue;
      spendByCat.set(row.category_id, (spendByCat.get(row.category_id) ?? 0) + row.amount_cents);
    }

    const body = {
      month: monthRaw,
      budgets: (res.results ?? []).map((r) => ({
        categoryId:    r.category_id,
        month:         r.month,
        amountCents:   r.amount_cents,
        rolloverCents: r.rollover_cents ?? 0,
        spentCents:    Math.max(spendByCat.get(r.category_id) ?? 0, 0),
      })),
    } satisfies BudgetsResponse;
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
  const core = openWriteSession(env.DB_CORE);
  try {
    await core.batch(
      items.map((i) =>
        core
          .prepare(
            `INSERT INTO budgets (id, user_id, category_id, month, amount_cents)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(user_id, category_id, month) DO UPDATE SET
               amount_cents = excluded.amount_cents,
               updated_at   = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
          )
          .bind(crypto.randomUUID(), user.id, i.categoryId, i.month, i.amountCents),
      ),
    );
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
