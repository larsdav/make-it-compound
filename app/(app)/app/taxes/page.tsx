import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import TaxCategoryEditor from "./TaxCategoryEditor";
import { suggestTaxLines } from "@/lib/ai/tax-suggest";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";

export const metadata: Metadata = {
  title: "Tax Summary",
  robots: { index: false, follow: false },
};

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

const TAX_LINE_LABELS: Record<string, string> = {
  mortgage_interest: "Mortgage interest (Sch A)",
  charitable:        "Charitable contributions (Sch A)",
  medical:           "Medical expenses (Sch A)",
  state_taxes:       "State & local taxes (Sch A)",
  business_expense:  "Business expenses (Sch C)",
  education:         "Education expenses",
  child_care:        "Child & dependent care",
};

export default async function TaxesPage() {
  const user = await getRequestUser();
  if (!user) redirect("/auth/sign-in");

  const env = await getEnvAsync();
  const now = new Date();
  const taxYear = now.getUTCMonth() >= 0 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  const yearStart = `${taxYear}-01-01`;
  const yearEnd   = `${taxYear}-12-31`;

  type CatRow = {
    id:       string;
    name:     string;
    icon:     string;
    color:    string;
    tax_line: string | null;
  };

  const scope  = await getHouseholdReadScope(user.id, env);
  const catSc  = householdScopeSql(scope, "user_id");
  const txnSc  = householdScopeSql(scope, "user_id");

  const [categoriesRes, spendRes] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT id, name, icon, color, tax_line
         FROM categories WHERE ${catSc.whereClause} AND is_archived = 0
         ORDER BY name`,
      )
      .bind(...catSc.binds)
      .all<CatRow>(),
    env.DB_LEDGER
      .prepare(
        `SELECT category_id, SUM(amount_cents) AS total
         FROM transactions
         WHERE ${txnSc.whereClause} AND date >= ? AND date <= ? AND amount_cents > 0
         GROUP BY category_id`,
      )
      .bind(...txnSc.binds, yearStart, yearEnd)
      .all<{ category_id: string | null; total: number }>(),
  ]);

  const categories = categoriesRes.results ?? [];
  const spendByCategory = new Map((spendRes.results ?? []).map((r) => [r.category_id, r.total]));

  // Compute deductible totals per tax line
  const byTaxLine: Record<string, { label: string; totalCents: number; categories: { name: string; icon: string; cents: number }[] }> = {};

  for (const cat of categories) {
    if (!cat.tax_line) continue;
    const spent = spendByCategory.get(cat.id) ?? 0;
    if (!byTaxLine[cat.tax_line]) {
      byTaxLine[cat.tax_line] = {
        label:       TAX_LINE_LABELS[cat.tax_line] ?? cat.tax_line,
        totalCents:  0,
        categories:  [],
      };
    }
    byTaxLine[cat.tax_line]!.totalCents += spent;
    byTaxLine[cat.tax_line]!.categories.push({ name: cat.name, icon: cat.icon, cents: spent });
  }

  const grandTotal = Object.values(byTaxLine).reduce((s, g) => s + g.totalCents, 0);
  const hasTaxData = Object.keys(byTaxLine).length > 0;

  // AI tax-line suggestions for untagged categories (cached 30d in KV).
  const untaggedNames = categories.filter((c) => !c.tax_line).map((c) => c.name);
  const suggestions = untaggedNames.length > 0
    ? await suggestTaxLines(user.id, untaggedNames, env)
    : {};

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Planning</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Tax Summary — {taxYear}</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Tag your budget categories with tax deduction types to auto-total potential deductions.
          This is a planning tool — always verify with a tax professional.
        </p>
      </div>

      {/* Category tax-line editor */}
      <TaxCategoryEditor
        categories={categories.map((c) => ({
          id:        c.id,
          name:      c.name,
          icon:      c.icon,
          color:     c.color,
          taxLine:   c.tax_line ?? null,
          suggested: suggestions[c.name] ?? null,
        }))}
        taxLineLabels={TAX_LINE_LABELS}
      />

      {/* Tax totals */}
      {hasTaxData ? (
        <div className="space-y-4">
          <div className="flex items-baseline justify-between">
            <h2 className="text-lg font-bold text-brand-black dark:text-white">
              {taxYear} deductible spending
            </h2>
            <p className="text-sm font-semibold text-brand-black dark:text-white">
              {fmt(grandTotal)} total
            </p>
          </div>

          {Object.entries(byTaxLine).map(([line, group]) => (
            <div key={line} className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm overflow-hidden">
              <div className="flex items-center justify-between px-5 py-3.5 border-b border-stone-100 dark:border-gray-800">
                <h3 className="text-sm font-semibold text-brand-black dark:text-white">{group.label}</h3>
                <span className="text-sm font-bold text-brand-black dark:text-white">{fmt(group.totalCents)}</span>
              </div>
              <div className="divide-y divide-stone-50 dark:divide-gray-800">
                {group.categories.map((c) => (
                  <div key={c.name} className="flex items-center gap-3 px-5 py-2.5">
                    <span className="text-base">{c.icon}</span>
                    <span className="text-sm text-brand-black dark:text-white flex-1">{c.name}</span>
                    <span className="text-sm font-medium text-slate-600 dark:text-slate-300">{fmt(c.cents)}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-8 text-center">
          <p className="text-slate-400 text-sm">
            No categories tagged yet. Use the editor above to mark which categories may be tax-deductible.
          </p>
        </div>
      )}

      <p className="text-xs text-slate-400 text-center">
        Totals include all {taxYear} spending in tagged categories. Not tax advice.
      </p>
    </div>
  );
}
