"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { adminUpdateClient, adminDeleteClient } from "@/app/(app)/actions";

interface Props {
  clientId: string;
  initialData: {
    full_name: string | null;
    status: "active" | "invited" | "paused";
    household_size: number | null;
    monthly_income_cents: number | null;
  };
}

export default function ClientEditPanel({ clientId, initialData }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [isDeleting, startDeleteTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const [fullName, setFullName] = useState(initialData.full_name ?? "");
  const [status, setStatus] = useState<"active" | "invited" | "paused">(initialData.status);
  const [householdSize, setHouseholdSize] = useState(
    initialData.household_size ? String(initialData.household_size) : ""
  );
  const [monthlyIncome, setMonthlyIncome] = useState(
    initialData.monthly_income_cents ? String(initialData.monthly_income_cents / 100) : ""
  );

  function handleSave() {
    setError(null);
    startTransition(async () => {
      const result = await adminUpdateClient(clientId, {
        full_name: fullName,
        status,
        household_size: householdSize ? parseInt(householdSize) : null,
        monthly_income_cents: monthlyIncome ? Math.round(parseFloat(monthlyIncome) * 100) : null,
      });
      if (result?.error) {
        setError(result.error);
      } else {
        setOpen(false);
        router.refresh();
      }
    });
  }

  function handleDelete() {
    startDeleteTransition(async () => {
      const result = await adminDeleteClient(clientId);
      if (result?.error) {
        setError(result.error);
        setDeleteConfirm(false);
      } else {
        router.push("/admin");
      }
    });
  }

  if (!open) {
    return (
      <div className="flex gap-3">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-brand-gold text-brand-black font-semibold text-sm rounded-xl hover:bg-amber-400 transition-colors"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
          </svg>
          Edit client
        </button>
        <button
          type="button"
          onClick={() => setDeleteConfirm(true)}
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-rose-50 text-rose-600 font-semibold text-sm rounded-xl hover:bg-rose-100 border border-rose-200 transition-colors"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
          </svg>
          Delete
        </button>

        {/* Delete confirmation modal */}
        {deleteConfirm && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="bg-white dark:bg-gray-900 rounded-2xl p-6 max-w-sm w-full shadow-xl">
              <h2 className="text-lg font-bold text-brand-black dark:text-white mb-2">Delete client?</h2>
              <p className="text-sm text-slate-500 mb-6">
                This permanently deletes the account, all transactions, budgets, goals, and data. This cannot be undone.
              </p>
              {error && <p className="text-sm text-rose-600 mb-4">{error}</p>}
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => { setDeleteConfirm(false); setError(null); }}
                  className="flex-1 px-4 py-2.5 rounded-xl border border-stone-200 dark:border-gray-700 text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-stone-50 dark:hover:bg-gray-800 transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={isDeleting}
                  className="flex-1 px-4 py-2.5 rounded-xl bg-rose-600 text-white text-sm font-semibold hover:bg-rose-700 transition-colors disabled:opacity-50"
                >
                  {isDeleting ? "Deleting…" : "Yes, delete"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-6 space-y-5">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold text-slate-500 uppercase tracking-widest">Edit client</h2>
        <button
          type="button"
          onClick={() => { setOpen(false); setError(null); }}
          className="text-slate-400 hover:text-slate-600 transition-colors"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5">Full name</label>
          <input
            type="text"
            value={fullName}
            onChange={e => setFullName(e.target.value)}
            className="w-full text-sm px-4 py-2.5 rounded-xl border border-stone-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green/30"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5">Status</label>
          <select
            value={status}
            onChange={e => setStatus(e.target.value as typeof status)}
            className="w-full text-sm px-4 py-2.5 rounded-xl border border-stone-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green/30"
          >
            <option value="active">Active</option>
            <option value="invited">Invited</option>
            <option value="paused">Paused</option>
          </select>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5">Household size</label>
          <input
            type="number"
            min="1"
            max="20"
            value={householdSize}
            onChange={e => setHouseholdSize(e.target.value)}
            placeholder="e.g. 4"
            className="w-full text-sm px-4 py-2.5 rounded-xl border border-stone-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green/30"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1.5">Monthly income ($)</label>
          <input
            type="number"
            min="0"
            step="0.01"
            value={monthlyIncome}
            onChange={e => setMonthlyIncome(e.target.value)}
            placeholder="e.g. 5000"
            className="w-full text-sm px-4 py-2.5 rounded-xl border border-stone-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green/30"
          />
        </div>
      </div>

      {error && <p className="text-sm text-rose-600">{error}</p>}

      <div className="flex justify-end gap-3">
        <button
          type="button"
          onClick={() => { setOpen(false); setError(null); }}
          className="px-4 py-2.5 rounded-xl border border-stone-200 dark:border-gray-700 text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-stone-50 dark:hover:bg-gray-800 transition-colors"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={handleSave}
          disabled={isPending}
          className="px-5 py-2.5 rounded-xl bg-brand-green text-white text-sm font-bold hover:bg-brand-green/90 transition-colors disabled:opacity-50"
        >
          {isPending ? "Saving…" : "Save changes"}
        </button>
      </div>
    </div>
  );
}
