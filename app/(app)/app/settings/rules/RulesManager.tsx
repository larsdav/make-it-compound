"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createCategoryRule, deleteCategoryRule, applyCategorizationRules } from "@/app/(app)/actions";
import CategoryOptions from "@/components/app/CategoryOptions";
import { recordRecentCategory } from "@/lib/ui/category-sort";

type Rule = { id: string; pattern: string; match_type: string; category_id: string; categories: { name: string; icon: string | null; color: string } | null };
type Category = { id: string; name: string; icon: string | null; color: string | null; is_income: boolean };

const MATCH_LABELS: Record<string, string> = { contains: "contains", startsWith: "starts with", exact: "exactly matches" };

export default function RulesManager({ rules, categories }: { rules: Rule[]; categories: Category[] }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [pattern, setPattern] = useState("");
  const [matchType, setMatchType] = useState("contains");
  const [categoryId, setCategoryId] = useState("");
  const [saving, setSaving] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const inputCls = "px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green";

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!pattern.trim()) { setAddError("Merchant pattern is required"); return; }
    if (!categoryId) { setAddError("Please select a category"); return; }
    setAddError(null);
    setSaving(true);
    const result = await createCategoryRule({ pattern: pattern.trim(), match_type: matchType, category_id: categoryId });
    setSaving(false);
    if (result?.error) { toast.error(result.error); return; }
    toast.success("Rule added");
    setPattern(""); setCategoryId("");
    router.refresh();
  }

  async function handleDelete(id: string) {
    const result = await deleteCategoryRule(id);
    if (result?.error) toast.error(result.error);
    else { toast.success("Rule deleted"); router.refresh(); }
  }

  function handleApply() {
    startTransition(async () => {
      const r = await applyCategorizationRules();
      toast.success(`Applied rules to ${r.applied} transaction${r.applied !== 1 ? "s" : ""}`, { description: r.applied === 0 ? "No uncategorized transactions matched." : undefined });
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      {/* Add rule form */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm p-6">
        <h2 className="text-sm font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest mb-4">New rule</h2>
        <form onSubmit={handleAdd} className="flex flex-wrap gap-3 items-end" noValidate aria-label="New categorization rule">
          <div className="flex-1 min-w-40">
            <label htmlFor="rule-pattern" className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              If merchant name… <span className="text-rose-500" aria-hidden="true">*</span>
            </label>
            <input
              id="rule-pattern"
              value={pattern}
              onChange={e => { setPattern(e.target.value); setAddError(null); }}
              placeholder="e.g. Amazon, Whole Foods"
              aria-required="true"
              aria-describedby={addError ? "rule-add-err" : undefined}
              aria-invalid={!!addError && !pattern.trim()}
              className={`${inputCls} w-full`}
            />
          </div>
          <div>
            <label htmlFor="rule-match-type" className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">Match type</label>
            <select id="rule-match-type" value={matchType} onChange={e => setMatchType(e.target.value)} className={inputCls}>
              <option value="contains">contains</option>
              <option value="startsWith">starts with</option>
              <option value="exact">exactly matches</option>
            </select>
          </div>
          <div className="flex-1 min-w-40">
            <label htmlFor="rule-category" className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Assign category <span className="text-rose-500" aria-hidden="true">*</span>
            </label>
            <select
              id="rule-category"
              value={categoryId}
              onChange={e => { setCategoryId(e.target.value); setAddError(null); if (e.target.value) recordRecentCategory(e.target.value); }}
              aria-required="true"
              aria-describedby={addError ? "rule-add-err" : undefined}
              aria-invalid={!!addError && !categoryId}
              className={`${inputCls} w-full`}
            >
              <option value="">Select…</option>
              <CategoryOptions categories={categories.filter(c => !c.is_income)} />
            </select>
          </div>
          <button
            type="submit"
            disabled={saving}
            aria-disabled={saving}
            className="px-5 py-2 bg-brand-green text-white rounded-xl text-sm font-semibold hover:bg-emerald-800 transition-colors disabled:opacity-50"
          >
            {saving ? "Adding…" : "Add rule"}
          </button>
        </form>
        {addError && <p id="rule-add-err" className="text-xs text-rose-600 mt-2" role="alert">{addError}</p>}
      </div>

      {/* Rules list */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-stone-100 dark:border-gray-800">
          <h2 className="text-sm font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest">
            {rules.length} rule{rules.length !== 1 ? "s" : ""}
          </h2>
          <button
            onClick={handleApply}
            disabled={isPending || rules.length === 0}
            className="px-3 py-1.5 text-xs font-semibold bg-brand-green/10 text-brand-green rounded-xl hover:bg-brand-green/20 transition-colors disabled:opacity-50"
          >
            {isPending ? "Applying…" : "Apply rules to uncategorized"}
          </button>
        </div>
        {rules.length === 0 ? (
          <p className="text-sm text-slate-400 text-center py-8">No rules yet. Add one above.</p>
        ) : (
          <div className="divide-y divide-stone-100 dark:divide-gray-800">
            {rules.map(rule => {
              const cat = Array.isArray(rule.categories) ? rule.categories[0] : rule.categories;
              return (
                <div key={rule.id} className="flex items-center gap-3 px-6 py-3.5">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-brand-black dark:text-white">
                      If name <span className="font-medium text-slate-500 dark:text-slate-400">{MATCH_LABELS[rule.match_type]}</span>{" "}
                      <span className="font-mono bg-stone-100 dark:bg-gray-800 px-1.5 py-0.5 rounded text-brand-black dark:text-white">{rule.pattern}</span>
                    </p>
                  </div>
                  {cat && (
                    <div className="flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full shrink-0"
                      style={{ backgroundColor: `${cat.color}20`, color: cat.color }}>
                      {cat.icon} {cat.name}
                    </div>
                  )}
                  <button
                    onClick={() => handleDelete(rule.id)}
                    className="p-2 text-slate-300 hover:text-rose-500 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-900/20 transition-colors shrink-0 min-w-[44px] min-h-[44px] flex items-center justify-center"
                    aria-label={`Delete rule: ${rule.pattern}`}
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                    </svg>
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
