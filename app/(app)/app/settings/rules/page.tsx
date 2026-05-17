import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import RulesManager from "./RulesManager";

type Rule = { id: string; pattern: string; match_type: string; category_id: string; categories: { name: string; icon: string; color: string } | null };

export const metadata: Metadata = { title: "Auto-categorization Rules", robots: { index: false, follow: false } };

export default async function RulesPage() {
  const supabase = await createClient();

  const [{ data: rules }, { data: categories }] = await Promise.all([
    supabase
      .from("category_rules")
      .select("id, pattern, match_type, category_id, categories(name, icon, color)")
      .order("created_at"),
    supabase
      .from("categories")
      .select("id, name, icon, color, is_income")
      .eq("is_archived", false)
      .order("sort_order"),
  ]);

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Settings</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Auto-categorization rules</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Rules auto-assign categories to transactions based on merchant name. Applied during CSV import and via &quot;Apply rules&quot; button.
        </p>
      </div>
      <RulesManager
        rules={(rules ?? []) as unknown as Rule[]}
        categories={categories ?? []}
      />
    </div>
  );
}
