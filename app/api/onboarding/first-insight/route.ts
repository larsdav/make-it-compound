/**
 * POST /api/onboarding/first-insight
 *
 * Generates the "wow moment" insight at the end of onboarding. Pulls the
 * user's onboarding answers + (if synced) the last 30 days of transaction
 * category totals, then hands them to Workers AI. Always returns 200 with
 * either a real or fallback insight — never blocks the wizard.
 */

import { NextResponse } from "next/server";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized } from "@/lib/api-error";
import { generateInsight, fallbackInsight } from "@/lib/ai/insights";
import type { BiggestStress } from "@/schemas/domain/lifecycle";

export async function POST() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return unauthorized();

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
  const { results } = await env.DB_LEDGER
    .prepare(
      `SELECT category_id, SUM(amount_cents) AS total_cents
       FROM transactions
       WHERE user_id = ? AND date >= ? AND amount_cents > 0
       GROUP BY category_id
       ORDER BY total_cents DESC
       LIMIT 5`,
    )
    .bind(user.id, since)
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
