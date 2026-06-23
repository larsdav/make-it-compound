import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import Heading from "@/components/ui/Heading";
import CategoriesManager from "./CategoriesManager";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";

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
       ORDER BY name COLLATE NOCASE`,
    )
    .bind(user.id)
    .all<RawCategory>();

  const categories = (results ?? []).map((c) => ({
    ...c,
    is_income: c.is_income === 1,
    is_archived: c.is_archived === 1,
  }));

  // PYF explainer — the method deliberately has no transaction categories,
  // so make clear what this manager still does (analytics, taxes, net-worth
  // tagging) and what it doesn't (drive their budget).
  const methodCtx = await getMethodPageContext(env, user.id).catch(() => null);
  const isPyf = methodCtx !== null && framedMethod(methodCtx) === "pay_yourself_first";

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Settings</p>
        <Heading level={2}>Categories</Heading>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mt-1">Manage your budget and transaction categories.</p>
      </div>
      {isPyf && (
        <div className="rounded-2xl border border-stone-200/70 dark:border-white/8 bg-stone-50 dark:bg-ink-750 px-5 py-4">
          <p className="text-sm text-gray-600 dark:text-ink-50/80">
            Your Pay Yourself First budget doesn&apos;t use categories — savings come out first
            and the rest is yours to spend, no tracking required. Categories here still power
            your analytics, taxes, and reports, but they never gate your spending.
          </p>
        </div>
      )}
      <CategoriesManager categories={categories} />
    </div>
  );
}
