import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import CategoriesManager from "./CategoriesManager";

export const metadata: Metadata = {
  title: "Categories",
  robots: { index: false, follow: false },
};

export default async function CategoriesPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  const { data: categories } = await supabase
    .from("categories")
    .select("id, name, icon, color, is_income, is_archived, sort_order")
    .eq("user_id", user!.id)
    .order("sort_order");

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Settings</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Categories</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">Manage your budget and transaction categories.</p>
      </div>
      <CategoriesManager categories={categories ?? []} />
    </div>
  );
}
