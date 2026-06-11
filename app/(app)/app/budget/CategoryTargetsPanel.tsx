"use client";

/**
 * Sinking Funds — per-category savings targets with a suggested monthly
 * set-aside. Self-contained card rendered below the budget editor (the editor
 * itself is left untouched). Progress is computed server-side and passed in;
 * this component only renders + drives the add/edit/remove server actions.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { setCategoryTarget, removeCategoryTarget } from "@/app/(app)/actions";
import type { TargetProgress } from "@/lib/category-targets";

export interface TargetItem {
  categoryId:        string;
  name:              string;
  icon:              string | null;
  color:             string | null;
  targetCents:       number;
  targetDate:        string | null;
  note:              string | null;
  currentBudgetCents: number;
  progress:          TargetProgress;
}

interface Props {
  items: TargetItem[];
  availableCategories: { id: string; name: string; icon: string | null }[];
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(cents / 100);
}

function fmtDate(iso: string) {
  return new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

export default function CategoryTargetsPanel({ items, availableCategories }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // editCat = category being edited (form fixed to it); "" = add mode.
  const [editCat, setEditCat] = useState<string>("");
  const [catId, setCatId] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState("");
  const [saving, setSaving] = useState(false);

  function startAdd() {
    setEditCat(""); setCatId(""); setAmount(""); setDate(""); setOpen(true);
  }
  function startEdit(it: TargetItem) {
    setEditCat(it.categoryId);
    setCatId(it.categoryId);
    setAmount((it.targetCents / 100).toFixed(0));
    setDate(it.targetDate ?? "");
    setOpen(true);
  }

  async function save() {
    const category_id = editCat || catId;
    const cents = Math.round(parseFloat(amount || "0") * 100);
    if (!category_id) { toast.error("Pick a category"); return; }
    if (!cents || cents <= 0) { toast.error("Enter a target amount"); return; }
    setSaving(true);
    let res: Awaited<ReturnType<typeof setCategoryTarget>>;
    try {
      res = await setCategoryTarget({
        category_id,
        target_cents: cents,
        target_date: date || null,
      });
    } catch {
      // Server action threw — clear saving so the button isn't stuck.
      setSaving(false);
      toast.error("Couldn't reach the server. Check your connection and try again.");
      return;
    }
    setSaving(false);
    if (res?.error) { toast.error(res.error); return; }
    toast.success("Target saved");
    setOpen(false);
    router.refresh();
  }

  async function remove(categoryId: string) {
    let res: Awaited<ReturnType<typeof removeCategoryTarget>>;
    try {
      res = await removeCategoryTarget(categoryId);
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
      return;
    }
    if (res?.error) { toast.error(res.error); return; }
    toast.success("Target removed");
    router.refresh();
  }

  // Nothing to show and nothing to add → hide entirely.
  if (items.length === 0 && availableCategories.length === 0) return null;

  return (
    <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none overflow-hidden">
      <div className="flex items-center justify-between px-6 py-3.5 bg-stone-50 dark:bg-ink-750 border-b border-stone-100 dark:border-white/5">
        <div>
          <p className="text-xs font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-widest">Sinking Funds</p>
          <p className="text-[11px] text-gray-500 dark:text-ink-50/65 mt-0.5">Save toward irregular costs — gifts, car repairs, annual bills.</p>
        </div>
        {!open && availableCategories.length > 0 && (
          <button
            onClick={startAdd}
            className="text-xs font-semibold text-brand-green dark:text-emerald-400 border border-brand-green/30 dark:border-emerald-400/30 rounded-lg px-2.5 py-1 hover:bg-brand-green/5 dark:hover:bg-emerald-400/10 transition-colors"
          >
            + Add target
          </button>
        )}
      </div>

      <div className="divide-y divide-stone-50 dark:divide-white/8">
        {items.map((it) => {
          const p = it.progress;
          const monthlyShort =
            p.suggestedMonthlyCents !== null && it.currentBudgetCents < p.suggestedMonthlyCents;
          return (
            <div key={it.categoryId} className="px-6 py-4">
              <div className="flex items-center justify-between mb-1.5 gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="text-lg w-6 text-center shrink-0">{it.icon ?? "🎯"}</span>
                  <span className="text-sm font-medium text-brand-black dark:text-ink-50 truncate">{it.name}</span>
                  {p.status === "reached" && (
                    <span className="text-[10px] font-semibold text-brand-green bg-brand-green/10 px-1.5 py-0.5 rounded-full shrink-0">Reached 🎉</span>
                  )}
                  {p.status === "overdue" && (
                    <span className="text-[10px] font-semibold text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30 px-1.5 py-0.5 rounded-full shrink-0">Past date</span>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button onClick={() => startEdit(it)} className="text-xs text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 px-1.5 py-1" aria-label={`Edit ${it.name} target`}>Edit</button>
                  <button onClick={() => remove(it.categoryId)} className="text-xs text-gray-400 hover:text-rose-500 px-1.5 py-1" aria-label={`Remove ${it.name} target`}>Remove</button>
                </div>
              </div>

              <div className="w-full bg-stone-100 dark:bg-ink-750 rounded-full h-1.5">
                <div className="h-1.5 rounded-full bg-brand-green transition-all" style={{ width: `${p.pctComplete}%` }} />
              </div>

              <div className="flex items-center justify-between mt-1.5 gap-2 flex-wrap">
                <p className="text-xs text-gray-500 dark:text-ink-50/65">
                  <span className="font-semibold text-brand-black dark:text-ink-50">{fmt(it.progress.savedCents)}</span> of {fmt(it.targetCents)}
                  {it.targetDate ? ` by ${fmtDate(it.targetDate)}` : " · No deadline"}
                </p>
                {p.suggestedMonthlyCents !== null && (
                  <p className={`text-xs font-medium ${monthlyShort ? "text-amber-700 dark:text-amber-400" : "text-brand-green dark:text-emerald-400"}`}>
                    Set aside {fmt(p.suggestedMonthlyCents)}/mo
                    {monthlyShort && it.currentBudgetCents > 0 && ` (you budget ${fmt(it.currentBudgetCents)})`}
                  </p>
                )}
              </div>
            </div>
          );
        })}

        {open && (
          <div className="px-6 py-4 bg-stone-50/60 dark:bg-ink-750/40">
            <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
              <div className="flex-1">
                <label htmlFor="target-cat" className="block text-[11px] font-medium text-gray-500 dark:text-ink-50/65 mb-1">Category</label>
                {editCat ? (
                  <div className="px-3 py-2 text-sm rounded-xl border border-stone-200 dark:border-white/5 bg-stone-100 dark:bg-ink-750 text-brand-black dark:text-ink-50">
                    {items.find((i) => i.categoryId === editCat)?.name ?? "Category"}
                  </div>
                ) : (
                  <select id="target-cat" value={catId} onChange={(e) => setCatId(e.target.value)}
                    className="w-full px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green">
                    <option value="">Select…</option>
                    {availableCategories.map((c) => (
                      <option key={c.id} value={c.id}>{c.icon ? `${c.icon} ` : ""}{c.name}</option>
                    ))}
                  </select>
                )}
              </div>
              <div className="relative">
                <label htmlFor="target-amt" className="block text-[11px] font-medium text-gray-500 dark:text-ink-50/65 mb-1">Goal</label>
                <span className="absolute left-2.5 top-[30px] text-gray-400 text-sm" aria-hidden="true">$</span>
                <input id="target-amt" type="text" inputMode="decimal" placeholder="1200" value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="w-full sm:w-28 pl-6 pr-2 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green" />
              </div>
              <div>
                <label htmlFor="target-date" className="block text-[11px] font-medium text-gray-500 dark:text-ink-50/65 mb-1">By (optional)</label>
                <input id="target-date" type="date" value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="w-full px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green" />
              </div>
              <div className="flex gap-2">
                <button onClick={() => setOpen(false)} className="px-3 py-2 text-sm text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 rounded-xl">Cancel</button>
                <button onClick={save} disabled={saving} className="px-4 py-2 text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white rounded-xl hover:bg-emerald-800 dark:hover:bg-evergreen transition-colors disabled:opacity-50">
                  {saving ? "Saving…" : "Save"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
