/**
 * POST /api/ask — "ask your money."
 *
 * Body: { question: string }. We parse the question into a structured intent
 * (lib/ask-money — deterministic, no model), run ONE scope-filtered SQL
 * aggregate, and template the answer. No transaction data leaves the worker;
 * no per-answer AI cost.
 *
 * Returns { answer, understood, intent }. When the question isn't recognised we
 * still 200 with a friendly hint so the client can render it inline.
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { unauthorized, badRequest } from "@/lib/api-error";
import { getCategoriesForScope } from "@/lib/categories-cache";
import { getHouseholdReadScope, householdScopeSql, getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import { getTransferCategoryIds, transferExclusionClause } from "@/lib/categories/system";
import { parseQuestion, timeframeRange, formatAnswer } from "@/lib/ask-money";

const BodySchema = z.object({ question: z.string().min(2).max(200) }).strict();

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const parsed = BodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return badRequest("Ask a question", parsed.error.issues);

  const env = await getEnvAsync();
  const scope = await getHouseholdReadScope(user.id, env);
  const categories = await getCategoriesForScope(scope.userIds, env);
  const names = categories.map((c) => c.name);

  const intent = parseQuestion(parsed.data.question, names);
  if (!intent.understood) {
    return NextResponse.json({
      understood: false,
      answer:
        "I can answer things like “how much did I spend on groceries this month?”, “what did I make last month?”, or “what’s my biggest expense this year?”",
      intent,
    });
  }

  const range = timeframeRange(intent.timeframe);
  const tSc = householdScopeSql(scope, "user_id");
  const transferIds = await getTransferCategoryIds(user.id, env);
  const xSc = transferExclusionClause(transferIds);

  // Resolve a category-name match to the scope's category ids.
  const matchedIds = intent.categoryQuery
    ? categories.filter((c) => c.name.toLowerCase() === intent.categoryQuery!.toLowerCase()).map((c) => c.id)
    : [];
  const catClause = matchedIds.length
    ? ` AND category_id IN (${matchedIds.map(() => "?").join(",")})`
    : "";

  let answer: string;

  if (intent.metric === "income") {
    const incomeIds = categories.filter((c) => c.is_income).map((c) => c.id);
    if (incomeIds.length === 0) {
      answer = formatAnswer({ intent, range, valueCents: 0 });
    } else {
      const row = await ledgerForUser(user.id, env)
        .prepare(
          `SELECT COALESCE(SUM(-amount_cents),0) AS total FROM transactions
           WHERE ${tSc.whereClause} AND date >= ? AND date <= ? AND amount_cents < 0
             AND category_id IN (${incomeIds.map(() => "?").join(",")})`,
        )
        .bind(...tSc.binds, range.start, range.end, ...incomeIds)
        .first<{ total: number }>();
      answer = formatAnswer({ intent, range, valueCents: Math.max(0, row?.total ?? 0) });
    }
  } else if (intent.metric === "top_category") {
    const row = await ledgerForUser(user.id, env)
      .prepare(
        `SELECT category_id, SUM(amount_cents) AS total FROM transactions
         WHERE ${tSc.whereClause} AND date >= ? AND date <= ? AND amount_cents > 0${xSc.sql}
         GROUP BY category_id ORDER BY total DESC LIMIT 1`,
      )
      .bind(...tSc.binds, range.start, range.end, ...xSc.binds)
      .first<{ category_id: string | null; total: number }>();
    const cat = row?.category_id ? categories.find((c) => c.id === row.category_id) : null;
    answer = formatAnswer({
      intent, range,
      topCategory: cat && row ? { name: cat.name, cents: row.total } : null,
    });
  } else if (intent.metric === "budget_remaining") {
    const { householdId } = await getHouseholdKey(user.id, env);
    const bScope = sharedResourceWhere(householdId, user.id);
    const monthStart = `${range.start.slice(0, 7)}-01`;
    const [budgetRow, spendRow] = await Promise.all([
      env.DB_CORE
        .prepare(`SELECT COALESCE(SUM(amount_cents),0) AS total FROM budgets WHERE ${bScope.sql} AND month = ?`)
        .bind(...bScope.binds, monthStart)
        .first<{ total: number }>(),
      ledgerForUser(user.id, env)
        .prepare(
          `SELECT COALESCE(SUM(amount_cents),0) AS total FROM transactions
           WHERE ${tSc.whereClause} AND date >= ? AND date <= ? AND amount_cents > 0${xSc.sql}`,
        )
        .bind(...tSc.binds, range.start, range.end, ...xSc.binds)
        .first<{ total: number }>(),
    ]);
    answer = formatAnswer({ intent, range, valueCents: (budgetRow?.total ?? 0) - (spendRow?.total ?? 0) });
  } else {
    // spend (optionally filtered by category)
    const row = await ledgerForUser(user.id, env)
      .prepare(
        `SELECT COALESCE(SUM(amount_cents),0) AS total, COUNT(*) AS n FROM transactions
         WHERE ${tSc.whereClause} AND date >= ? AND date <= ? AND amount_cents > 0${xSc.sql}${catClause}`,
      )
      .bind(...tSc.binds, range.start, range.end, ...xSc.binds, ...matchedIds)
      .first<{ total: number; n: number }>();
    answer = formatAnswer({ intent, range, valueCents: row?.total ?? 0, txnCount: row?.n ?? 0 });
  }

  return NextResponse.json({ understood: true, answer, intent });
}
