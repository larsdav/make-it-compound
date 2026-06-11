import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import CategoriesManager from "./CategoriesManager";

export const metadata: Metadata = {
  title: "Categories",
  robots: { index: false, follow: false },
};

export default async function CategoriesPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const env = await getEnvAsync();

  type RawCategory = {
    id: string;
    name: string;
    icon: string | null;
    color: string | null;
    is_income: number;
    kind: string;
    flow_role: string | null;
    is_archived: number;
    sort_order: number;
  };

  const { results } = await env.DB_CORE
    .prepare(
      `SELECT id, name, icon, color, is_income, kind, flow_role, is_archived, sort_order
       FROM categories WHERE user_id = ?
       ORDER BY sort_order`,
    )
    .bind(user.id)
    .all<RawCategory>();

  const categories = (results ?? []).map((c) => ({
    ...c,
    is_income: c.is_income === 1,
    is_archived: c.is_archived === 1,
  }));

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Settings</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50">Categories</h1>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mt-1">Manage your budget and transaction categories.</p>
      </div>
      <CategoriesManager categories={categories} />
    </div>
  );
}
