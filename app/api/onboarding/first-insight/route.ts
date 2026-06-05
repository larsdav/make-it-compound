/**
 * POST /api/onboarding/first-insight
 *
 * Generates the "wow moment" insight at the end of onboarding. Pulls the
 * user's onboarding answers + (if synced) the last 30 days of transaction
 * category totals, then hands them to Workers AI. Always returns 200 with
 * either a real or fallback insight — never blocks the wizard.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { unauthorized, rateLimited } from "@/lib/api-error";
import { rateLimit } from "@/lib/rate-limit";
import { generateInsight, fallbackInsight } from "@/lib/ai/insights";
import type { BiggestStress } from "@/schemas/domain/lifecycle";
import { getTransferCategoryIds, transferExclusionClause } from "@/lib/categories/system";

export async function POST() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  // Per-user limit on the AI inference call. This endpoint isn't cached
  // (every onboarding completion is a fresh generation), so the budget
  // ceiling is purely the rate limit. 5/min is plenty — onboarding fires
  // this exactly once on the success step.
  const rl = rateLimit(`onboarding-first-insight:${user.id}`, 5, 60_000);
  if (!rl.allowed) return rateLimited(Math.ceil((rl.resetAt - Date.now()) / 1000));

  const env = await getEnvAsync();

  const answers = await env.DB_CORE
    .prepare(
      `SELECT monthly_take_home, biggest_stress
       FROM onboarding_answers WHERE user_id = ? LIMIT 1`,
    )
    .bind(user.id)
    .first<{ monthly_take_home: number; biggest_stress: BiggestStress }>();

  // Last 30 days category totals (best-effort — may be empty for first-sync users).
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const transferIds = await getTransferCategoryIds(user.id, env);
  const xSc = transferExclusionClause(transferIds);
  const { results } = await ledgerForUser(user.id, env)
    .prepare(
      `SELECT category_id, SUM(amount_cents) AS total_cents
       FROM transactions
       WHERE user_id = ? AND date >= ? AND amount_cents > 0${xSc.sql}
       GROUP BY category_id
       ORDER BY total_cents DESC
       LIMIT 5`,
    )
    .bind(user.id, since, ...xSc.binds)
    .all<{ category_id: string | null; total_cents: number }>();

  let topCategories: Array<{ category: string; dollars: number }> = [];
  const catIds = (results ?? []).map((r) => r.category_id).filter((x): x is string => !!x);
  if (catIds.length > 0) {
    const ph = catIds.map(() => "?").join(",");
    const cats = await env.DB_CORE
      .prepare(`SELECT id, name FROM categories WHERE id IN (${ph})`)
      .bind(...catIds)
      .all<{ id: string; name: string }>();
    const nameById = new Map((cats.results ?? []).map((c) => [c.id, c.name]));
    topCategories = (results ?? [])
      .filter((r) => r.category_id && nameById.has(r.category_id))
      .map((r) => ({
        category: nameById.get(r.category_id!) ?? "Other",
        dollars:  Math.round(r.total_cents / 100),
      }));
  }

  const result = await generateInsight(
    {
      userId:                user.id,
      monthlyTakeHomeCents:  answers?.monthly_take_home ?? null,
      biggestStress:         answers?.biggest_stress    ?? null,
      topCategories,
      variant:               "onboarding",
    },
    env,
  ) ?? fallbackInsight(answers?.biggest_stress ?? null);

  return NextResponse.json(result);
}
