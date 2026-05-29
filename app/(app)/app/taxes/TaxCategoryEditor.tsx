"use client";

import { useState } from "react";
import { toast } from "sonner";

interface Category {
  id:        string;
  name:      string;
  icon:      string;
  color:     string;
  taxLine:   string | null;
  suggested: string | null;
}

interface Props {
  categories:    Category[];
  taxLineLabels: Record<string, string>;
}

export default function TaxCategoryEditor({ categories, taxLineLabels }: Props) {
  const [cats, setCats]   = useState(categories);
  const [saving, setSaving] = useState<string | null>(null);
  const [open, setOpen]   = useState(false);

  async function setTaxLine(catId: string, taxLine: string | null) {
    setSaving(catId);
    try {
      const res = await fetch(`/api/categories/${catId}/tax-line`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taxLine }),
      });
      if (!res.ok) { toast.error("Could not save tax tag"); return; }
      setCats((prev) => prev.map((c) => c.id === catId ? { ...c, taxLine } : c));
    } finally {
      setSaving(null);
    }
  }

  const tagged   = cats.filter((c) => c.taxLine !== null);
  const untagged = cats.filter((c) => c.taxLine === null);

  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm overflow-hidden">
      <button
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between px-5 py-4 text-left"
      >
        <div>
          <h2 className="text-sm font-bold text-brand-black dark:text-white">Tag Categories as Deductible</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            {tagged.length > 0
              ? `${tagged.length} categor${tagged.length === 1 ? "y" : "ies"} tagged`
              : "No categories tagged yet"}
          </p>
        </div>
        <svg
          className={`w-4 h-4 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`}
          fill="none" stroke="currentColor" viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open && (
        <div className="border-t border-stone-100 dark:border-gray-800">
          {tagged.length > 0 && (
            <>
              <p className="px-5 pt-4 pb-2 text-xs font-bold text-slate-400 uppercase tracking-wider">Tagged</p>
              <div className="divide-y divide-stone-50 dark:divide-gray-800">
                {tagged.map((c) => (
                  <CategoryRow
                    key={c.id} cat={c}
                    taxLineLabels={taxLineLabels}
                    saving={saving === c.id}
                    onChange={(val) => setTaxLine(c.id, val)}
                  />
                ))}
              </div>
            </>
          )}
          {untagged.length > 0 && (
            <>
              <p className="px-5 pt-4 pb-2 text-xs font-bold text-slate-400 uppercase tracking-wider border-t border-stone-100 dark:border-gray-800">
                Not tagged
              </p>
              <div className="divide-y divide-stone-50 dark:divide-gray-800">
                {untagged.map((c) => (
                  <CategoryRow
                    key={c.id} cat={c}
                    taxLineLabels={taxLineLabels}
                    saving={saving === c.id}
                    onChange={(val) => setTaxLine(c.id, val)}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function CategoryRow({
  cat, taxLineLabels, saving, onChange,
}: {
  cat:           Category;
  taxLineLabels: Record<string, string>;
  saving:        boolean;
  onChange:      (val: string | null) => void;
}) {
  return (
    <div className="flex items-center gap-3 px-5 py-3">
      <div
        className="w-8 h-8 rounded-xl flex items-center justify-center text-sm shrink-0"
        style={{ backgroundColor: `${cat.color}18` }}
      >
        {cat.icon}
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm text-brand-black dark:text-white truncate">{cat.name}</p>
        {cat.taxLine === null && cat.suggested && taxLineLabels[cat.suggested] && (
          <span className="flex items-center gap-1.5 mt-0.5">
            <button
              onClick={() => onChange(cat.suggested)}
              disabled={saving}
              className="text-[10px] font-semibold text-brand-green hover:underline disabled:opacity-50"
            >
              ✨ Suggested: {taxLineLabels[cat.suggested]} — apply
            </button>
            <span
              className="inline-flex items-center text-[9px] font-semibold text-slate-500 dark:text-slate-400 cursor-help"
              title="AI-suggested based on your category name. You can override it with the dropdown."
              aria-label="AI suggestion — tap for details"
            >
              AI ⓘ
            </span>
          </span>
        )}
      </div>
      <select
        value={cat.taxLine ?? ""}
        onChange={(e) => onChange(e.target.value || null)}
        disabled={saving}
        className="text-xs border border-stone-200 dark:border-gray-600 rounded-lg px-2 py-1.5 bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green disabled:opacity-50 max-w-40"
      >
        <option value="">Not deductible</option>
        {Object.entries(taxLineLabels).map(([key, label]) => (
          <option key={key} value={key}>{label}</option>
        ))}
      </select>
    </div>
  );
}
