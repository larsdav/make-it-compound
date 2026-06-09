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
 *     budgets: [{ categoryId, amountCents, month }, ...]
 *   }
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
import { getHouseholdKey, sharedResourceWhere } from "@/lib/household";

const log = logger.child({ module: "api.budget" });

const monthSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function currentMonthIso(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

interface BudgetRow {
  category_id:  string;
  month:        string;
  amount_cents: number;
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
    const res = await env.DB_CORE
      .prepare(`SELECT category_id, month, amount_cents FROM budgets WHERE ${scope.sql} AND month = ?`)
      .bind(...scope.binds, monthRaw)
      .all<BudgetRow>();

    const body = {
      month: monthRaw,
      budgets: (res.results ?? []).map((r) => ({
        categoryId:  r.category_id,
        month:       r.month,
        amountCents: r.amount_cents,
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
