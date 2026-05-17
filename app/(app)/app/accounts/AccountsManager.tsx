"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createAccount, updateAccount, deleteAccount, type AccountInput } from "@/app/(app)/actions";

type Account = {
  id: string;
  name: string;
  mask: string | null;
  type: string;
  subtype: string;
  institution_name: string | null;
  current_balance_cents: number;
  available_balance_cents: number | null;
  is_manual: boolean;
};

const TYPES = ["depository", "credit", "loan", "investment", "other"];
const SUBTYPES = ["checking", "savings", "credit card", "auto", "mortgage", "student", "money market", "other"];

function capitalize(s: string) {
  return s.replace(/\b\w/g, c => c.toUpperCase());
}

const inputCls = "w-full px-3 py-2 border border-stone-200 dark:border-gray-600 rounded-xl text-sm text-brand-black dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-brand-green bg-white dark:bg-gray-800";
const labelCls = "block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1";

const SUBTYPE_COLOR: Record<string, string> = {
  checking:      "bg-blue-50 text-blue-700",
  savings:       "bg-emerald-50 text-emerald-700",
  "credit card": "bg-rose-50 text-rose-700",
  auto:          "bg-amber-50 text-amber-700",
  mortgage:      "bg-amber-50 text-amber-700",
  student:       "bg-purple-50 text-purple-700",
};

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

function AccountForm({
  initial,
  onSave,
  onCancel,
  saving,
}: {
  initial?: Partial<Account>;
  onSave: (data: AccountInput) => Promise<void>;
  onCancel: () => void;
  saving: boolean;
}) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 bg-stone-50 dark:bg-gray-800 rounded-xl border border-stone-200 dark:border-gray-700">
      <div className="sm:col-span-2">
        <label className={labelCls}>Account name</label>
        <input name="name" type="text" defaultValue={initial?.name ?? ""} placeholder="Chase Checking" className={inputCls} form="acct-form" />
      </div>
      <div>
        <label className={labelCls}>Institution</label>
        <input name="institution_name" type="text" defaultValue={initial?.institution_name ?? ""} placeholder="Chase" className={inputCls} form="acct-form" />
      </div>
      <div>
        <label className={labelCls}>Last 4 digits</label>
        <input name="mask" type="text" maxLength={4} defaultValue={initial?.mask ?? ""} placeholder="4821" className={inputCls} form="acct-form" />
      </div>
      <div>
        <label className={labelCls}>Account type</label>
        <select name="type" defaultValue={initial?.type ?? "depository"} className={inputCls} form="acct-form">
          {TYPES.map(t => <option key={t} value={t}>{capitalize(t)}</option>)}
        </select>
      </div>
      <div>
        <label className={labelCls}>Subtype</label>
        <select name="subtype" defaultValue={initial?.subtype ?? "checking"} className={inputCls} form="acct-form">
          {SUBTYPES.map(t => <option key={t} value={t}>{capitalize(t)}</option>)}
        </select>
      </div>
      <div>
        <label className={labelCls}>Current balance</label>
        <div className="relative">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm">$</span>
          <input name="current_balance" type="number" step="0.01" defaultValue={initial?.current_balance_cents != null ? (initial.current_balance_cents / 100).toFixed(2) : ""} placeholder="0.00" className={`${inputCls} pl-6`} form="acct-form" />
        </div>
      </div>
      <div>
        <label className={labelCls}>Available balance</label>
        <div className="relative">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm">$</span>
          <input name="available_balance" type="number" step="0.01" defaultValue={initial?.available_balance_cents != null ? (initial.available_balance_cents / 100).toFixed(2) : ""} placeholder="optional" className={`${inputCls} pl-6`} form="acct-form" />
        </div>
      </div>
      <div className="sm:col-span-2 flex justify-end gap-2 pt-1">
        <button type="button" onClick={onCancel} className="px-4 py-2 text-sm text-slate-500 dark:text-slate-400 hover:text-brand-black dark:hover:text-white rounded-xl hover:bg-stone-100 dark:hover:bg-gray-700 transition-colors">Cancel</button>
        <button type="submit" form="acct-form" disabled={saving} className="px-5 py-2 text-sm font-semibold bg-brand-green text-white rounded-xl hover:bg-emerald-800 transition-colors disabled:opacity-50">
          {saving ? "Saving…" : "Save account"}
        </button>
      </div>
    </div>
  );
}

export default function AccountsManager({ accounts: initialAccounts }: { accounts: Account[] }) {
  const router = useRouter();
  const [accounts, setAccounts] = useState(initialAccounts);
  const [showAdd, setShowAdd] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState("");

  async function handleCreate(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true); setError("");
    const fd = new FormData(e.currentTarget);
    const result = await createAccount(Object.fromEntries(fd) as AccountInput);
    setSaving(false);
    if (result.error) { toast.error(result.error); setError(result.error); return; }
    toast.success("Account added");
    setShowAdd(false);
    router.refresh();
  }

  async function handleEdit(e: React.FormEvent<HTMLFormElement>, id: string) {
    e.preventDefault();
    setSaving(true); setError("");
    const fd = new FormData(e.currentTarget);
    const result = await updateAccount(id, Object.fromEntries(fd) as AccountInput);
    setSaving(false);
    if (result.error) { toast.error(result.error); setError(result.error); return; }
    toast.success("Account updated");
    setEditId(null);
    router.refresh();
  }

  async function handleDelete(id: string, name: string) {
    if (!confirm(`Delete "${name}"? This will also remove all linked transactions.`)) return;
    // Optimistic: remove from list immediately, restore on error
    setDeletingId(id);
    const prev = accounts;
    setAccounts(a => a.filter(x => x.id !== id));
    const result = await deleteAccount(id);
    setDeletingId(null);
    if (result.error) {
      setAccounts(prev);
      toast.error(result.error);
      setError(result.error);
      return;
    }
    toast.success("Account deleted");
    router.refresh();
  }

  const groups: Record<string, Account[]> = {};
  for (const a of accounts) {
    const key = a.institution_name ?? "Manual Accounts";
    if (!groups[key]) groups[key] = [];
    groups[key].push(a);
  }

  return (
    <div className="space-y-4">
      {error && <p className="text-sm text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-4 py-3">{error}</p>}

      {accounts.length === 0 && !showAdd && (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-10 text-center">
          <div className="w-14 h-14 rounded-2xl bg-brand-green/10 text-brand-green flex items-center justify-center mx-auto mb-4 text-2xl">🏦</div>
          <p className="text-sm font-semibold text-brand-black dark:text-white mb-1">No accounts yet</p>
          <p className="text-xs text-slate-400 dark:text-slate-500 mb-5 max-w-xs mx-auto">
            Add your checking, savings, credit cards, and loans to track your complete financial picture.
          </p>
          <button
            onClick={() => setShowAdd(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-brand-green text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors"
          >
            <span className="text-lg leading-none">+</span> Add your first account
          </button>
        </div>
      )}

      {Object.entries(groups).map(([institution, accts]) => {
        const groupBalance = accts.reduce((s, a) =>
          (a.type === "credit" || a.type === "loan") ? s - Math.abs(a.current_balance_cents) : s + a.current_balance_cents, 0);
        return (
          <div key={institution} className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-stone-100 dark:border-gray-800">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-brand-green/10 text-brand-green flex items-center justify-center font-bold text-sm">
                  {institution.slice(0, 2).toUpperCase()}
                </div>
                <p className="font-semibold text-brand-black dark:text-white">{institution}</p>
              </div>
              <p className={`text-sm font-semibold ${groupBalance >= 0 ? "text-brand-black dark:text-white" : "text-rose-600"}`}>
                {fmt(Math.abs(groupBalance))}
              </p>
            </div>
            <div className="divide-y divide-stone-50 dark:divide-gray-800">
              {accts.map(a => (
                <div key={a.id}>
                  {editId === a.id ? (
                    <div className="p-4">
                      <form id="acct-form" onSubmit={e => handleEdit(e, a.id)} />
                      <AccountForm initial={a} onSave={async () => {}} onCancel={() => setEditId(null)} saving={saving} />
                    </div>
                  ) : (
                    <div className="flex items-center gap-4 px-6 py-4 hover:bg-stone-50 dark:hover:bg-gray-800 transition-colors group">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-medium text-brand-black dark:text-white">{a.name}</p>
                          {a.mask && <p className="text-xs text-slate-400 dark:text-slate-500">····{a.mask}</p>}
                          {!a.is_manual && <span className="text-xs bg-blue-50 text-blue-600 font-medium px-1.5 py-0.5 rounded">Plaid</span>}
                        </div>
                        <span className={`inline-block text-xs font-medium px-2 py-0.5 rounded-full mt-1 capitalize ${SUBTYPE_COLOR[a.subtype] ?? "bg-stone-100 dark:bg-gray-700 text-slate-600 dark:text-slate-300"}`}>
                          {a.subtype}
                        </span>
                      </div>
                      <div className="text-right shrink-0">
                        <p className={`text-sm font-semibold ${a.current_balance_cents < 0 ? "text-rose-600" : "text-brand-black dark:text-white"}`}>
                          {a.current_balance_cents < 0 ? "-" : ""}{fmt(Math.abs(a.current_balance_cents))}
                        </p>
                        {a.type === "credit" && a.available_balance_cents != null && (
                          <p className="text-xs text-slate-400 dark:text-slate-500 mt-0.5">{fmt(a.available_balance_cents)} available</p>
                        )}
                      </div>
                      {a.is_manual && (
                        <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                          <button onClick={() => setEditId(a.id)} disabled={deletingId === a.id} className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-brand-green rounded-lg hover:bg-stone-100 dark:hover:bg-gray-800 transition-colors disabled:opacity-30" title="Edit">
                            <EditIcon />
                          </button>
                          <button onClick={() => handleDelete(a.id, a.name)} disabled={deletingId === a.id} className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-rose-500 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors disabled:opacity-30" title="Delete">
                            {deletingId === a.id ? <span className="w-4 h-4 border-2 border-rose-300 border-t-rose-500 rounded-full animate-spin inline-block" /> : <TrashIcon />}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        );
      })}

      {/* Add account */}
      {showAdd ? (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-4">
          <p className="text-sm font-semibold text-brand-black dark:text-white mb-3">Add manual account</p>
          <form id="acct-form" onSubmit={handleCreate} />
          <AccountForm onSave={async () => {}} onCancel={() => setShowAdd(false)} saving={saving} />
        </div>
      ) : (
        <button
          onClick={() => setShowAdd(true)}
          className="flex items-center gap-2 text-sm font-semibold text-brand-green hover:text-brand-gold transition-colors px-2 py-1"
        >
          <span className="text-lg leading-none">+</span> Add account
        </button>
      )}
    </div>
  );
}

function EditIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
    </svg>
  );
}
function TrashIcon() {
  return (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
    </svg>
  );
}
