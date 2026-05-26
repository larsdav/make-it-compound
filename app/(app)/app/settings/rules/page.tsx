import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { getHouseholdKey, getHouseholdReadScope } from "@/lib/household";
import RulesManager from "./RulesManager";

type Rule = {
  id: string;
  pattern: string;
  match_type: string;
  category_id: string;
  categories: { name: string; icon: string; color: string } | null;
};

export const metadata: Metadata = { title: "Auto-categorization Rules", robots: { index: false, follow: false } };

export default async function RulesPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");
  const env = await getEnvAsync();

  type RawRule = { id: string; pattern: string; match_type: string; category_id: string };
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
            `SELECT id, pattern, match_type, category_id
             FROM category_rules
             WHERE household_id = ? OR (household_id IS NULL AND user_id = ?)
             ORDER BY created_at`,
          )
          .bind(householdId, user.id)
          .all<RawRule>()
      : env.DB_CORE
          .prepare(
            `SELECT id, pattern, match_type, category_id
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
  const rules: Rule[] = (rulesRes.results ?? []).map((r) => {
    const cat = catById.get(r.category_id);
    return {
      ...r,
      categories: cat ? { name: cat.name, icon: cat.icon, color: cat.color } : null,
    };
  });

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Settings</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Auto-Categorization Rules</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Rules auto-assign categories to transactions based on merchant name. Applied during CSV import and via &quot;Apply rules&quot; button.
        </p>
      </div>
      <RulesManager
        rules={rules}
        categories={categories}
      />
    </div>
  );
}
