import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { getHouseholdKey, getHouseholdReadScope } from "@/lib/household";
import { analyzeRules, type AnalyzableRule } from "@/lib/categories/rule-conflicts";
import RulesManager from "./RulesManager";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";

export const metadata: Metadata = { title: "Auto-Categorization Rules", robots: { index: false, follow: false } };

export default async function RulesPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const env = await getEnvAsync();

  type RawRule = {
    id: string; pattern: string; match_type: string; category_id: string;
    amount_cents: number | null; entity_id: string | null; created_at: string | null;
  };
  type RawCategory = { id: string; name: string; icon: string; color: string; is_income: number };

  // Rules are household-scoped: a member sees household rules + their own
  // pre-household (solo) rules. Categories follow the same household read
  // scope used by /app/transactions so the dropdown shows the same options.
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = await getHouseholdReadScope(user.id, env);
  const memberIdsPh = scope.userIds.map(() => "?").join(",");

  const [rulesRes, categoriesRes] = await Promise.all([
    householdId
      ? env.DB_CORE
          .prepare(
            `SELECT id, pattern, match_type, category_id, amount_cents, entity_id, created_at
             FROM category_rules
             WHERE household_id = ? OR (household_id IS NULL AND user_id = ?)
             ORDER BY created_at`,
          )
          .bind(householdId, user.id)
          .all<RawRule>()
      : env.DB_CORE
          .prepare(
            `SELECT id, pattern, match_type, category_id, amount_cents, entity_id, created_at
             FROM category_rules WHERE user_id = ?
             ORDER BY created_at`,
          )
          .bind(user.id)
          .all<RawRule>(),
    env.DB_CORE
      .prepare(
        `SELECT id, name, icon, color, is_income FROM categories
         WHERE user_id IN (${memberIdsPh}) AND is_archived = 0
         ORDER BY sort_order`,
      )
      .bind(...scope.userIds)
      .all<RawCategory>(),
  ]);

  const categories = (categoriesRes.results ?? []).map((c) => ({
    ...c,
    is_income: c.is_income === 1,
  }));
  const catById = new Map(categories.map((c) => [c.id, c]));
  const analyzable: AnalyzableRule[] = (rulesRes.results ?? []).map((r) => ({
    id: r.id,
    pattern: r.pattern,
    matchType: r.match_type,
    amountCents: r.amount_cents,
    categoryId: r.category_id,
    categoryName: catById.get(r.category_id)?.name ?? null,
    entityId: r.entity_id,
    createdAt: r.created_at,
  }));
  const analysis = analyzeRules(analyzable);

  const methodCtx = await getMethodPageContext(env, user.id).catch(() => null);
  const isPyf = methodCtx !== null && framedMethod(methodCtx) === "pay_yourself_first";

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Settings</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50">Auto-Categorization Rules</h1>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mt-1">
          Rules auto-assign categories to transactions based on merchant name. Applied during sync, CSV import, and via the &quot;Apply rules&quot; button.
        </p>
      </div>
      {isPyf && (
        <div className="rounded-2xl border border-stone-200/70 dark:border-white/8 bg-stone-50 dark:bg-ink-750 px-5 py-4">
          <p className="text-sm text-gray-600 dark:text-ink-50/80">
            Heads up: your Pay Yourself First budget doesn&apos;t use categories, so rules here
            only affect analytics, taxes, and reports — never your available-to-spend.
          </p>
        </div>
      )}
      <RulesManager
        analysis={analysis}
        categories={categories}
      />
    </div>
  );
}
