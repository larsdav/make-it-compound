"use client";

import { useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { updateTransactionCategory, updateTransactionNote } from "@/app/(app)/actions";

interface Category {
  id: string;
  name: string;
  icon: string;
  color: string;
}

interface Transaction {
  id: string;
  name: string;
  merchant_name: string | null;
  amount_cents: number;
  pending: boolean;
  notes: string | null;
  categories: { name: string; icon: string; color: string } | null;
  accounts: { name: string; mask: string | null } | null;
  category_id: string | null;
}

interface Props {
  transaction: Transaction;
  allCategories: Category[];
  isRecurring?: boolean;
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

export default function TransactionRow({ transaction: t, allCategories, isRecurring }: Props) {
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const [categoryId, setCategoryId] = useState(t.category_id ?? "");
  const [notes, setNotes] = useState(t.notes ?? "");
  const [saving, setSaving] = useState(false);
  const notesRef = useRef<HTMLInputElement>(null);

  const cat = allCategories.find(c => c.id === categoryId) ?? (t.categories as Category | null);
  const acct = t.accounts as { name: string; mask: string | null } | null;

  async function handleCategoryChange(newCatId: string) {
    setCategoryId(newCatId);
    setSaving(true);
    await updateTransactionCategory(t.id, newCatId || null);
    setSaving(false);
    router.refresh();
  }

  async function handleNotesSave() {
    if (notes === (t.notes ?? "")) return;
    setSaving(true);
    await updateTransactionNote(t.id, notes);
    setSaving(false);
    router.refresh();
  }

  return (
    <div className={`transition-colors ${expanded ? "bg-stone-50" : "hover:bg-stone-50"}`}>
      {/* Main row */}
      <button
        onClick={() => setExpanded(v => !v)}
        className="w-full flex items-center gap-4 px-5 py-3.5 text-left"
      >
        <div
          className="w-9 h-9 rounded-xl flex items-center justify-center text-base shrink-0"
          style={{ backgroundColor: cat?.color ? `${cat.color}18` : "#f5f5f4" }}
        >
          {cat?.icon ?? "💳"}
        </div>

        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-brand-black truncate">
            {t.merchant_name ?? t.name}
          </p>
          <div className="flex items-center gap-2 mt-0.5">
            {cat && (
              <span
                className="text-xs font-medium px-1.5 py-0.5 rounded-md"
                style={{ backgroundColor: `${cat.color}18`, color: cat.color }}
              >
                {cat.name}
              </span>
            )}
            {acct && (
              <span className="text-xs text-slate-400">
                {acct.name}{acct.mask ? ` ····${acct.mask}` : ""}
              </span>
            )}
            {t.pending && <span className="text-xs text-amber-600 font-medium">Pending</span>}
            {isRecurring && <span className="text-xs text-blue-500 font-medium">↻ Recurring</span>}
            {t.notes && <span className="text-xs text-slate-400 italic truncate max-w-32">{t.notes}</span>}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <p className={`text-sm font-semibold ${t.amount_cents < 0 ? "text-brand-green" : "text-brand-black"}`}>
            {t.amount_cents < 0 ? "+" : ""}{fmt(Math.abs(t.amount_cents))}
          </p>
          <svg
            className={`w-4 h-4 text-slate-300 transition-transform ${expanded ? "rotate-180" : ""}`}
            fill="none" stroke="currentColor" viewBox="0 0 24 24"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </div>
      </button>

      {/* Expanded edit panel */}
      {expanded && (
        <div className="px-5 pb-4 border-t border-stone-100 pt-3 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Category */}
            <div>
              <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5">
                Category
              </label>
              <select
                value={categoryId}
                onChange={e => handleCategoryChange(e.target.value)}
                disabled={saving}
                className="w-full px-3 py-2 border border-stone-200 rounded-xl text-sm bg-white text-brand-black focus:outline-none focus:ring-2 focus:ring-brand-green disabled:opacity-50"
              >
                <option value="">Uncategorized</option>
                {allCategories.map(c => (
                  <option key={c.id} value={c.id}>{c.icon} {c.name}</option>
                ))}
              </select>
            </div>

            {/* Notes */}
            <div>
              <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5">
                Notes
              </label>
              <input
                ref={notesRef}
                type="text"
                value={notes}
                onChange={e => setNotes(e.target.value)}
                onBlur={handleNotesSave}
                onKeyDown={e => { if (e.key === "Enter") { e.currentTarget.blur(); } }}
                disabled={saving}
                placeholder="Add a note…"
                className="w-full px-3 py-2 border border-stone-200 rounded-xl text-sm text-brand-black placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-green disabled:opacity-50"
              />
            </div>
          </div>
          {saving && <p className="text-xs text-slate-400">Saving…</p>}
        </div>
      )}
    </div>
  );
}
