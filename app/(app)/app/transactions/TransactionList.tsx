"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import TransactionRow from "./TransactionRow";
import CategoryOptions from "@/components/app/CategoryOptions";
import { recordRecentCategory } from "@/lib/ui/category-sort";
import Input from "@/components/ui/Input";
import Select from "@/components/ui/Select";
import Button from "@/components/ui/Button";
import Alert from "@/components/ui/Alert";
import Card from "@/components/ui/Card";
import Dialog from "@/components/ui/Dialog";
import {
  createTransaction,
  bulkUpdateTransactionCategory,
  bulkDeleteTransactions,
  bulkSetExcludedFromRate,
  deleteTransaction,
  type TransactionInput,
} from "@/app/(app)/actions";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

interface Category {
  id: string;
  name: string;
  icon: string | null;
  color: string | null;
}

interface Account {
  id: string;
  name: string;
  mask: string | null;
}

interface Transaction {
  id: string;
  user_id: string;          // ownership for household-shared rows
  date: string;
  name: string;
  merchant_name: string | null;
  /** Plaid Enrich's cleaned merchant name (e.g. "Amazon" instead of
   *  "AMZN MKTP US*1A2B3"). When non-null this is what the UI shows. */
  merchant_name_normalized?: string | null;
  amount_cents: number;
  pending: boolean;
  notes: string | null;
  categories: { name: string; icon: string | null; color: string | null } | null;
  accounts: { name: string; mask: string | null } | null;
  category_id: string | null;
  is_manual?: boolean;
  /** AI categorization confidence. 'low' surfaces a "tap to confirm"
   *  affordance so the user can correct the guess in one click. */
  ai_confidence?: "high" | "medium" | "low" | null;
  merchant_logo_url?: string | null;
  /** User-marked one-off — excluded from the savings rate, health score, and
   *  every budget-method category/envelope/bucket (migration 0067) but still
   *  shown in spending charts. */
  excluded_from_rate?: boolean;
  /** Category breakdown when this transaction has been split. Empty array
   *  when not split. The parent's category_id is null while splits exist. */
  splits?: TransactionSplit[];
}

interface TransactionSplit {
  category_id: string | null;
  category_name: string | null;
  category_icon: string | null;
  category_color: string | null;
  amount_cents: number;
  note: string | null;
}

interface Props {
  grouped: Record<string, Transaction[]>;
  dates: string[];
  allCategories: Category[];
  recurringSet: string[];
  accounts: Account[];
  activeMonth: string;
  duplicateIds?: Set<string>;
  /** Id of the user viewing this page. Mutation controls (delete,
   *  inline-edit) only render on transactions owned by this id; the
   *  server gates with the same check. */
  currentUserId: string;
  /** Display name + avatar for other household members. Missing entries
   *  fall back to a generic "Household member" label in the row chip. */
  memberInfo?: Record<string, { name: string; avatarUrl: string | null }>;
  /** Transaction ids that appear in a status='suggested' transfer_pair.
   *  Surface an inline "Looks like a transfer" hint so the user can
   *  confirm/reject the pair from the suggested-transfers card. */
  suggestedTransferIds?: Set<string>;
  /** Method-aware bucket chips: transaction id → the method bucket/category
   *  it's assigned to (zero-based category, 50/30/20 bucket, custom bucket).
   *  Empty for plan-ahead / PYF / no-method users. */
  methodBuckets?: Record<string, string>;
  /** transaction id → current assignment TARGET id (preselects the chip's
   *  picker; absent = unmapped). */
  methodBucketIds?: Record<string, string>;
  /** Assignable buckets for the viewer's method (active only). Non-empty
   *  makes the chip an inline picker (manual wins over AI). */
  methodBucketOptions?: { id: string; name: string }[];
  /** The resolved mapping-table method, null otherwise. */
  methodKey?: "zero_based" | "fifty_thirty_twenty" | "custom" | "envelope" | null;
  /** Methodology-neutral method display name for the chip tooltip. */
  methodLabel?: string | null;
  /** Ledger-category→bucket links for the resolved method (migration 0098):
   *  category_id → bucket target id. */
  categoryLinks?: Record<string, string>;
  /** Receipt-attachment counts (migration 0137) — transaction id → number of
   *  attached receipts. Drives each row's 📎 badge. Plain object (not a Map)
   *  so it survives the RSC → client-component serialization boundary. */
  attachmentCounts?: Record<string, number>;
  /** txnId → matched receipt line-item name for the active `q` search
   *  (2026-07-16) — renders the "Receipt: …" hint on the row. */
  receiptMatches?: Record<string, string>;
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

function formatDateHeader(iso: string) {
  const d = new Date(iso + "T12:00:00");
  const today = new Date();
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
  if (iso === today.toISOString().split("T")[0]!) return "Today";
  if (iso === yesterday.toISOString().split("T")[0]!) return "Yesterday";
  return d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
}

export default function TransactionList({ grouped, dates, allCategories, recurringSet, accounts, activeMonth: _activeMonth, duplicateIds, currentUserId, memberInfo = {}, suggestedTransferIds, methodBuckets = {}, methodBucketIds = {}, methodBucketOptions = [], methodKey = null, methodLabel, categoryLinks = {}, attachmentCounts = {}, receiptMatches = {} }: Props) {
  const router = useRouter();
  // Evaluated on each render so "today" is never stale past midnight.
  const today = new Date().toISOString().split("T")[0]!;
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectMode, setSelectMode] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);

  // Keyboard shortcuts
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement).tagName;
      const isTyping = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if (e.key === "/" && !isTyping) {
        e.preventDefault();
        (window as unknown as { __txnSearchFocus?: () => void }).__txnSearchFocus?.();
      }
      if (e.key === "n" && !isTyping) {
        e.preventDefault();
        setShowAddForm(v => !v);
      }
      if (e.key === "s" && !isTyping) {
        e.preventDefault();
        setSelectMode(v => !v);
        setSelectedIds(new Set());
      }
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, []);
  const [bulkCategoryId, setBulkCategoryId] = useState("");
  const [bulkSaving, setBulkSaving] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [bulkExcluding, setBulkExcluding] = useState(false);
  // Styled confirmation dialogs — replace browser confirm().
  const [bulkDeleteConfirmOpen, setBulkDeleteConfirmOpen] = useState(false);
  const [singleDeleteConfirm, setSingleDeleteConfirm] = useState<string | null>(null);
  const [addSaving, setAddSaving] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const recurringMerchants = new Set(recurringSet);

  // Add form state. Default account_id to the first available account so the
  // user doesn't have to remember to pick one — submitting with an empty
  // account_id fails the NOT-NULL constraint at the DB level.
  const [addForm, setAddForm] = useState<TransactionInput>({
    date: today,
    name: "",
    amount: "",
    category_id: "",
    account_id: accounts[0]?.id ?? "",
    notes: "",
    is_income: false,
  });

  function toggleSelect(id: string) {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function toggleSelectAll() {
    const allIds = dates.flatMap(d => grouped[d]!.map(t => t.id));
    if (selectedIds.size === allIds.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(allIds));
    }
  }

  async function handleBulkCategorize() {
    if (!bulkCategoryId) return;
    setBulkSaving(true);
    let result: Awaited<ReturnType<typeof bulkUpdateTransactionCategory>>;
    try {
      result = await bulkUpdateTransactionCategory(
        Array.from(selectedIds),
        bulkCategoryId || null
      );
    } catch (err) {
      // Selection is deliberately KEPT on failure so the same bulk action can be
      // retried without re-picking every row.
      setBulkSaving(false);
      logClientError("transactions.bulk_categorize_failed", err, { module: "app.transactions", count: selectedIds.size });
      toastActionError(err, "Couldn't categorize those transactions. Check your connection and try again — your selection is still here.");
      return;
    }
    setBulkSaving(false);
    if (result?.error) {
      toast.error(result.error);
      return;
    }
    setSelectedIds(new Set());
    setSelectMode(false);
    setBulkCategoryId("");
    router.refresh();
  }

  async function handleBulkDelete() {
    setBulkDeleteConfirmOpen(false);
    const ids = Array.from(selectedIds);
    setBulkDeleting(true);
    let result: Awaited<ReturnType<typeof bulkDeleteTransactions>>;
    try {
      result = await bulkDeleteTransactions(ids);
    } catch (err) {
      setBulkDeleting(false);
      logClientError("transactions.bulk_delete_failed", err, { module: "app.transactions", count: ids.length });
      toastActionError(err, "Couldn't delete those transactions. Check your connection and try again — nothing was deleted.");
      return;
    }
    setBulkDeleting(false);
    if (result?.error) {
      toast.error(result.error);
      return;
    }
    setSelectedIds(new Set());
    setSelectMode(false);
    router.refresh();
  }

  async function handleBulkMarkOneOff() {
    const ids = Array.from(selectedIds);
    setBulkExcluding(true);
    let result: Awaited<ReturnType<typeof bulkSetExcludedFromRate>>;
    try {
      result = await bulkSetExcludedFromRate(ids, true);
    } catch (err) {
      setBulkExcluding(false);
      logClientError("transactions.bulk_one_off_failed", err, { module: "app.transactions", count: ids.length });
      toastActionError(err, "Couldn't mark those as one-offs. Check your connection and try again — your selection is still here.");
      return;
    }
    setBulkExcluding(false);
    if (result?.error) {
      toast.error(result.error);
      return;
    }
    const changed = result?.changed ?? 0;
    if (changed === 0) {
      // Income rows + partner-owned rows are skipped server-side.
      toast.info("Nothing changed — one-offs only apply to your own expense transactions.");
    } else {
      toast.success(
        `${changed} transaction${changed === 1 ? "" : "s"} marked as a one-off — kept out of your budget and savings rate.`,
      );
    }
    setSelectedIds(new Set());
    setSelectMode(false);
    router.refresh();
  }

  async function handleAddTransaction() {
    if (!addForm.name.trim()) { setAddError("Name is required"); return; }
    if (!addForm.amount || parseFloat(addForm.amount) <= 0) { setAddError("Amount must be greater than 0"); return; }
    // transactions.account_id is NOT NULL — surface this client-side rather
    // than letting the server reject with a generic DB error.
    if (!addForm.account_id) {
      setAddError(
        accounts.length === 0
          ? "Add an account first — Settings → Accounts."
          : "Pick an account before saving.",
      );
      return;
    }
    setAddSaving(true);
    setAddError(null);
    let result: Awaited<ReturnType<typeof createTransaction>>;
    try {
      result = await createTransaction(addForm);
    } catch (err) {
      // Form stays open and populated — this surface reports inline, so the
      // banner copy tracks whatever the toast said.
      setAddSaving(false);
      logClientError("transactions.create_failed", err, { module: "app.transactions" });
      setAddError(toastActionError(err, "Couldn't save the transaction. Check your connection and try again — your entries are still here."));
      return;
    }
    setAddSaving(false);
    if (result?.error) { setAddError(result.error); return; }
    setShowAddForm(false);
    setAddForm({ date: today, name: "", amount: "", category_id: "", account_id: accounts[0]?.id ?? "", notes: "", is_income: false });
    router.refresh();
  }

  async function handleDeleteTransaction(id: string) {
    setSingleDeleteConfirm(null);
    let result: Awaited<ReturnType<typeof deleteTransaction>>;
    try {
      result = await deleteTransaction(id);
    } catch (err) {
      logClientError("transactions.delete_failed", err, { module: "app.transactions" });
      toastActionError(err, "Couldn't delete the transaction. Check your connection and try again — it's still there.");
      return;
    }
    if (result?.error) {
      toast.error(result.error);
      return;
    }
    router.refresh();
  }

  const totalSelected = selectedIds.size;

  return (
    <div>
      {/* Action toolbar */}
      <div className="flex flex-wrap items-center gap-2 mb-4" title="Keyboard shortcuts: n = new transaction, / = search, s = select mode">
        <Button
          type="button"
          variant="primary"
          onClick={() => setShowAddForm(v => !v)}
          className="px-3.5 py-2 rounded-xl gap-1.5"
          leadingIcon={
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
          }
        >
          Add Transaction
        </Button>
        <button
          type="button"
          onClick={() => { setSelectMode(v => !v); setSelectedIds(new Set()); }}
          className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-semibold transition-colors border ${
            selectMode
              ? "bg-brand-black text-white border-brand-black"
              : "bg-white dark:bg-ink-800 border-stone-200 dark:border-white/5 text-gray-600 dark:text-ink-50/80 hover:border-gray-300 dark:hover:border-white/15"
          }`}
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
          </svg>
          {selectMode ? "Cancel selection" : "Select"}
        </button>
        {selectMode && dates.flatMap(d => grouped[d]!).length > 0 && (
          <button
            type="button"
            onClick={toggleSelectAll}
            className="text-xs text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 transition-colors"
          >
            {selectedIds.size === dates.flatMap(d => grouped[d]!).length ? "Deselect all" : "Select all"}
          </button>
        )}
      </div>

      {/* Add Transaction form */}
      {showAddForm && accounts.length === 0 && (
        <Alert variant="warning" title="Add an Account First" className="mb-4">
          Transactions have to live inside an account. Open{" "}
          <Link href="/app/accounts" className="underline font-medium hover:text-amber-700">Accounts</Link>{" "}
          to add a checking, savings, or credit card account — then come back and the form will let you save.
        </Alert>
      )}
      {showAddForm && accounts.length > 0 && (
        <Card bordered className="p-5 mb-4 border border-brand-green/20">
          <h3 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-4">Add Transaction</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="add-txn-date" className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5">Date</label>
              <input
                id="add-txn-date"
                type="date"
                value={addForm.date}
                onChange={e => setAddForm(f => ({ ...f, date: e.target.value }))}
                className="w-full px-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green"
              />
            </div>
            <Input
              id="add-txn-name"
              label="Merchant / Name"
              type="text"
              value={addForm.name}
              onChange={e => { setAddForm(f => ({ ...f, name: e.target.value })); setAddError(null); }}
              placeholder="e.g. Whole Foods"
              maxLength={200}
            />
            <div>
              <label htmlFor="add-txn-amount" className="block text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-1.5">Amount</label>
              <div className="flex gap-2 items-center">
                <div className="relative flex-1">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">$</span>
                  <input
                    id="add-txn-amount"
                    type="text"
                    inputMode="decimal"
                    value={addForm.amount}
                    onChange={e => { setAddForm(f => ({ ...f, amount: e.target.value })); setAddError(null); }}
                    placeholder="0.00"
                    className="w-full pl-7 pr-3 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-sm text-brand-black dark:text-ink-50 dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green"
                  />
                </div>
                <div className="flex rounded-xl border border-stone-200 dark:border-white/5 overflow-hidden shrink-0">
                  <button
                    type="button"
                    onClick={() => setAddForm(f => ({ ...f, is_income: false }))}
                    className={`px-3 py-2 text-xs font-semibold transition-colors ${!addForm.is_income ? "bg-brand-black text-white" : "bg-white dark:bg-ink-750 text-gray-500 dark:text-ink-50/65 hover:bg-stone-50 dark:hover:bg-ink-700"}`}
                  >
                    Expense
                  </button>
                  <button
                    type="button"
                    onClick={() => setAddForm(f => ({ ...f, is_income: true }))}
                    className={`px-3 py-2 text-xs font-semibold transition-colors ${addForm.is_income ? "bg-brand-green dark:bg-pine-deep text-white" : "bg-white dark:bg-ink-750 text-gray-500 dark:text-ink-50/65 hover:bg-stone-50 dark:hover:bg-ink-700"}`}
                  >
                    Income
                  </button>
                </div>
              </div>
            </div>
            <Select
              id="add-txn-category"
              label="Category"
              value={addForm.category_id}
              onChange={e => { setAddForm(f => ({ ...f, category_id: e.target.value })); if (e.target.value) recordRecentCategory(e.target.value); }}
            >
              <option value="">Uncategorized</option>
              <CategoryOptions categories={allCategories} />
            </Select>
            {accounts.length > 0 && (
              <Select
                id="add-txn-account"
                label="Account"
                value={addForm.account_id}
                onChange={e => setAddForm(f => ({ ...f, account_id: e.target.value }))}
              >
                <option value="">No account</option>
                {accounts.map(a => (
                  <option key={a.id} value={a.id}>{a.name}{a.mask ? ` ····${a.mask}` : ""}</option>
                ))}
              </Select>
            )}
            <div className={accounts.length > 0 ? "" : "sm:col-span-2"}>
              <Input
                id="add-txn-notes"
                label="Notes"
                type="text"
                value={addForm.notes}
                onChange={e => setAddForm(f => ({ ...f, notes: e.target.value }))}
                placeholder="Optional note"
                maxLength={500}
              />
            </div>
          </div>

          {addError && <p className="text-xs text-rose-500 mt-3">{addError}</p>}

          <div className="flex justify-end gap-2 mt-4">
            <button
              type="button"
              onClick={() => { setShowAddForm(false); setAddError(null); }}
              className="px-4 py-2 text-sm text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 rounded-xl hover:bg-stone-100 dark:hover:bg-ink-750 transition-colors"
            >
              Cancel
            </button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={handleAddTransaction}
              loading={addSaving}
            >
              {addSaving ? "Saving…" : "Add Transaction"}
            </Button>
          </div>
        </Card>
      )}

      {/* Bulk action bar */}
      {selectMode && totalSelected > 0 && (
        <div className="bg-brand-black text-white rounded-2xl px-5 py-3.5 mb-4 flex flex-wrap items-center gap-3">
          <span className="text-sm font-semibold">{totalSelected} selected</span>
          <div className="flex-1 min-w-0 flex flex-wrap items-center gap-2">
            <select
              value={bulkCategoryId}
              onChange={e => { setBulkCategoryId(e.target.value); if (e.target.value) recordRecentCategory(e.target.value); }}
              className="flex-1 min-w-36 px-3 py-1.5 bg-white/10 border border-white/20 rounded-xl text-sm text-white focus:outline-none focus:ring-2 focus:ring-brand-gold"
            >
              <option value="">Uncategorized</option>
              <CategoryOptions categories={allCategories} optionClassName="text-brand-black bg-white" />
            </select>
            <Button
              type="button"
              onClick={handleBulkCategorize}
              disabled={bulkSaving}
              variant="accent"
              size="sm"
              loading={bulkSaving}
            >
              {bulkSaving ? "Applying…" : "Apply category"}
            </Button>
          </div>
          <button
            type="button"
            onClick={handleBulkMarkOneOff}
            disabled={bulkExcluding}
            title="Mark the selected expenses as one-offs (e.g. a car repair). Keeps them out of your budget categories, savings rate, and budget-health score, but they still show in your spending charts."
            className="flex items-center gap-1.5 px-3.5 py-1.5 bg-white/10 text-white border border-white/20 rounded-xl text-sm font-semibold hover:bg-white/20 transition-colors disabled:opacity-50"
          >
            {bulkExcluding ? "Marking…" : "Mark one-off"}
          </button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => setBulkDeleteConfirmOpen(true)}
            disabled={bulkDeleting}
          >
            {bulkDeleting ? "Deleting…" : "Delete"}
          </Button>
          <button
            type="button"
            onClick={() => setSelectedIds(new Set())}
            className="text-xs text-white/60 hover:text-white transition-colors"
          >
            Clear
          </button>
        </div>
      )}

      {/* Transaction groups */}
      <div className="space-y-6">
        {dates.map(date => {
          const daySpend = grouped[date]!.filter(t => t.amount_cents > 0).reduce((s, t) => s + t.amount_cents, 0);
          const dayIncome = grouped[date]!.filter(t => t.amount_cents < 0).reduce((s, t) => s + Math.abs(t.amount_cents), 0);
          return (
          <div key={date}>
            <div className="flex items-center gap-3 mb-3">
              <p className="text-xs font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">
                {formatDateHeader(date)}
              </p>
              <div className="flex-1 h-px bg-stone-200 dark:bg-ink-700" />
              {/* Show income separately on days it landed so a payday doesn't
                  read as a low-spend day. Outflow stays the default figure. */}
              {dayIncome > 0 && (
                <p className="text-xs font-semibold text-brand-green">+{fmt(dayIncome)}</p>
              )}
              {daySpend > 0 && (
                <p className="text-xs text-gray-500 dark:text-ink-50/65">{fmt(daySpend)}</p>
              )}
            </div>

            <Card bordered className="divide-y divide-stone-50 dark:divide-white/8 overflow-hidden">
              {grouped[date]!.map(t => (
                <div key={t.id} className={`flex items-stretch ${selectMode ? "pr-0" : ""}`}>
                  {selectMode && (
                    <label className="flex items-center pl-4 pr-2 cursor-pointer shrink-0" aria-label={`Select transaction ${t.name}`}>
                      <input
                        type="checkbox"
                        checked={selectedIds.has(t.id)}
                        onChange={() => toggleSelect(t.id)}
                        className="w-4 h-4 accent-brand-green rounded"
                      />
                    </label>
                  )}
                  <div className="flex-1 min-w-0">
                    <TransactionRow
                      transaction={t}
                      allCategories={allCategories}
                      isRecurring={recurringMerchants.has((t.merchant_name ?? t.name).toLowerCase().trim())}
                      isManual={t.is_manual ?? false}
                      isDuplicate={duplicateIds?.has(t.id) ?? false}
                      isSuggestedTransfer={suggestedTransferIds?.has(t.id) ?? false}
                      methodBucket={methodBuckets[t.id] ?? null}
                      methodBucketId={methodBucketIds[t.id] ?? null}
                      methodBucketOptions={methodBucketOptions}
                      methodKey={methodKey}
                      methodLabel={methodLabel ?? null}
                      categoryLinks={categoryLinks}
                      attachmentCount={attachmentCounts[t.id] ?? 0}
                      receiptMatch={receiptMatches[t.id] ?? null}
                      // onDelete only on rows the current user owns.
                      // Server gates this too — household-shared rows
                      // can't be mutated by anyone but their owner —
                      // but hiding the button removes the misleading
                      // toast a member would otherwise see clicking
                      // delete on a sibling's transaction.
                      onDelete={
                        t.is_manual && t.user_id === currentUserId
                          ? (id) => setSingleDeleteConfirm(id)
                          : undefined
                      }
                      owner={
                        t.user_id !== currentUserId
                          ? (memberInfo[t.user_id] ?? { name: "Household member", avatarUrl: null })
                          : undefined
                      }
                    />
                  </div>
                </div>
              ))}
            </Card>
          </div>
          );
        })}
      </div>

      {/* Single transaction delete confirmation */}
      <Dialog
        open={singleDeleteConfirm !== null}
        onClose={() => setSingleDeleteConfirm(null)}
        title="Delete this transaction?"
        footer={
          <>
            <Button
              type="button"
              variant="neutral"
              size="sm"
              onClick={() => setSingleDeleteConfirm(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => singleDeleteConfirm && handleDeleteTransaction(singleDeleteConfirm)}
            >
              Delete
            </Button>
          </>
        }
      >
        <p className="text-sm text-sage leading-relaxed">
          This will permanently remove the transaction. This cannot be undone.
        </p>
      </Dialog>

      {/* Bulk delete confirmation */}
      <Dialog
        open={bulkDeleteConfirmOpen}
        onClose={() => setBulkDeleteConfirmOpen(false)}
        title={`Delete ${selectedIds.size} transaction${selectedIds.size === 1 ? "" : "s"}?`}
        footer={
          <>
            <Button
              type="button"
              variant="neutral"
              size="sm"
              onClick={() => setBulkDeleteConfirmOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={handleBulkDelete}
            >
              Delete
            </Button>
          </>
        }
      >
        <p className="text-sm text-sage leading-relaxed">
          Only manually-added transactions will be removed — Plaid-synced transactions are skipped.
          This cannot be undone.
        </p>
      </Dialog>
    </div>
  );
}
