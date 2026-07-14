"use client";

/**
 * Zero-based dashboard view — rendered on /app when the user's resolved
 * budget method is zero_based with a completed setup. Method-specific UI
 * lives under components/dashboard/zero-based/ (one folder per method —
 * CLAUDE.md rule; don't fold method logic into shared components).
 *
 * Self-fetches GET /api/zero-based/summary, which also runs the lazy
 * Workers-AI mapping pass over unmapped current-month transactions — that
 * can take a couple seconds, so it stays off the RSC hot path behind this
 * skeleton. Transactions the AI couldn't confidently place (< 0.7) appear
 * in "Needs a category" with a manual picker.
 *
 * With `canEdit` (the /app/budget render, owner only — partners and the home
 * dashboard stay read-only) each category row carries inline Edit (rename,
 * monthly budget, reorder within its group) and Delete (soft delete; the
 * 409 transactions_mapped orphan/reassign flow is preserved), each group
 * carries "+ Add category", "+ Add a group" trails the list, and an advisory
 * left-to-assign footer appears (unbalanced budgets still save — the
 * assigned-equals-income invariant is onboarding-only, Gap 13). This
 * replaced the separate budget-targets editor section (2026-06-12); the
 * endpoints are unchanged.
 */

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { fmtCentsRound } from "@/lib/format";
import SetupIncompleteSection from "@/components/errors/SetupIncompleteSection";
import PickerOptions from "@/components/app/PickerOptions";
import { recordRecentPick, sortCategoriesAlpha } from "@/lib/ui/category-sort";
import { useTargetsSavedListener } from "@/components/budget/targets/targets-refresh";
import { parseDollarsToCents, centsToDollarInput } from "@/components/budget/targets/currency";
import BucketLinkPicker from "@/components/budget/targets/BucketLinkPicker";
import BucketTransactionsSheet from "@/components/budget/BucketTransactionsSheet";
import { MethodDashboardCard, MethodBadge } from "@/components/dashboard/MethodDashboardCard";
import LearnMoreLink from "@/components/ui/LearnMoreLink";
import type { ZeroBasedSummaryResponse } from "@/schemas/api/responses";

type CategoryRow = ZeroBasedSummaryResponse["categories"][number];

interface PendingDelete {
  categoryId: string;
  mappedCount: number;
  choice: "reassign" | "orphan";
  reassignTo: string;
}

function barColor(spent: number, budget: number): string {
  if (budget <= 0) return "bg-stone-300 dark:bg-ink-700";
  const ratio = spent / budget;
  if (ratio > 1)    return "bg-rose-500";
  if (ratio >= 0.8) return "bg-amber-400";
  return "bg-emerald-500";
}

const inputClass =
  "px-3 py-2 rounded-xl border border-stone-200 dark:border-white/8 bg-white dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green dark:focus:ring-pine";

const saveButtonClass =
  "px-4 py-2 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:opacity-90 transition-opacity disabled:opacity-50 min-h-[40px]";

const ghostButtonClass =
  "px-3 py-2 rounded-xl text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:bg-stone-100 dark:hover:bg-ink-750 transition-colors min-h-[40px]";

const addLinkClass =
  "px-3 py-1.5 rounded-xl text-sm font-semibold text-brand-green dark:text-mint hover:bg-brand-green/10 dark:hover:bg-pine/15 transition-colors min-h-[36px]";

export default function ZeroBasedDashboard({ canEdit = false }: { canEdit?: boolean }) {
  const [data, setData] = useState<ZeroBasedSummaryResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [assigning, setAssigning] = useState<string | null>(null);
  const [assignError, setAssignError] = useState<string | null>(null);
  const [drill, setDrill] = useState<{ id: string; name: string; spent: number } | null>(null);

  // Inline editing (canEdit only).
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftBudget, setDraftBudget] = useState("");
  const [busy, setBusy] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [addingToGroup, setAddingToGroup] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newAmountInput, setNewAmountInput] = useState("");
  const [newGroupName, setNewGroupName] = useState("");

  const load = useCallback((skipMapping: boolean) => {
    fetch(`/api/zero-based/summary${skipMapping ? "?map=0" : ""}`)
      .then((r) => (r.ok ? (r.json() as Promise<ZeroBasedSummaryResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => { setData(d); setFailed(false); })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => { load(false); }, [load]);

  // Income edits (the income card on /app/budget) broadcast a saved event —
  // refetch so the rows reconcile.
  useTargetsSavedListener(useCallback(() => load(true), [load]));

  async function assign(transactionId: string, categoryId: string) {
    if (!categoryId || !data) return;
    const previous = data;
    const txn = data.unmapped.find((t) => t.id === transactionId);
    if (!txn) return;
    // Optimistic: move the transaction onto the category immediately; the
    // post-success reload reconciles with server truth, and a failure
    // restores the snapshot (2026-06-12 audit — Gap 14 §4.1).
    setAssignError(null);
    setAssigning(transactionId);
    setData({
      ...data,
      unmapped: data.unmapped.filter((t) => t.id !== transactionId),
      categories: data.categories.map((c) =>
        c.id === categoryId
          ? { ...c, spentCents: c.spentCents + txn.amountCents, remainingCents: c.remainingCents - txn.amountCents }
          : c,
      ),
    });
    try {
      const res = await fetch("/api/zero-based/mappings", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ transactionId, categoryId }),
      });
      if (!res.ok) throw new Error(String(res.status));
      load(true);
    } catch {
      setData(previous);
      setAssignError("Couldn't save that category — try again.");
    } finally {
      setAssigning(null);
    }
  }

  async function savePatch(id: string, body: Record<string, string | number>): Promise<boolean> {
    try {
      const res = await fetch(`/api/settings/budget/zero-based/categories/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        toast.error("Couldn't save that change. Please try again.");
        return false;
      }
      return true;
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
      return false;
    }
  }

  function startEdit(row: CategoryRow) {
    setEditingId(row.id);
    setDraftName(row.name);
    setDraftBudget(centsToDollarInput(row.budgetCents));
    setPendingDelete(null);
  }

  async function saveEdit(row: CategoryRow) {
    const name = draftName.trim();
    const cents = parseDollarsToCents(draftBudget);
    if (!name) { toast.error("Give the category a name"); return; }
    if (cents === null) { toast.error("Enter a valid dollar amount"); return; }
    setBusy(true);
    const ok = await savePatch(row.id, { name, monthlyBudgetCents: cents });
    setBusy(false);
    if (ok) {
      toast.success("Category updated");
      setEditingId(null);
      load(true);
    }
  }

  async function moveRow(row: CategoryRow, direction: -1 | 1) {
    if (!data) return;
    const groupRows = data.categories.filter((c) => c.group === row.group);
    const idx = groupRows.findIndex((c) => c.id === row.id);
    const swapWith = groupRows[idx + direction];
    if (!swapWith || row.sortOrder === undefined || swapWith.sortOrder === undefined) return;
    setBusy(true);
    const okA = await savePatch(row.id, { sortOrder: swapWith.sortOrder });
    const okB = okA && await savePatch(swapWith.id, { sortOrder: row.sortOrder });
    setBusy(false);
    if (okA && okB) load(true);
  }

  async function requestDelete(row: CategoryRow) {
    if (!data) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/settings/budget/zero-based/categories/${row.id}`, { method: "DELETE" });
      if (res.ok) {
        toast.success(`Deleted ${row.name}`);
        setEditingId(null);
        load(true);
        return;
      }
      const resData = (await res.json().catch(() => null)) as { code?: string; count?: number } | null;
      if (res.status === 409 && resData?.code === "transactions_mapped") {
        const fallback = data.categories.find((c) => c.id !== row.id);
        setPendingDelete({
          categoryId:  row.id,
          mappedCount: resData.count ?? 0,
          choice:      "reassign",
          reassignTo:  fallback?.id ?? "",
        });
      } else {
        toast.error("Couldn't delete that category. Please try again.");
      }
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (!pendingDelete || !data) return;
    const row = data.categories.find((c) => c.id === pendingDelete.categoryId);
    setBusy(true);
    try {
      const body =
        pendingDelete.choice === "reassign" && pendingDelete.reassignTo
          ? { reassignTo: pendingDelete.reassignTo }
          : { orphan: true };
      const res = await fetch(`/api/settings/budget/zero-based/categories/${pendingDelete.categoryId}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        toast.error("Couldn't delete that category. Please try again.");
        return;
      }
      const resData = (await res.json()) as { transactionsRemapped: number; transactionsOrphaned: number };
      setPendingDelete(null);
      setEditingId(null);
      if (resData.transactionsOrphaned > 0) {
        toast.success(
          `Deleted ${row?.name ?? "category"} — ${resData.transactionsOrphaned} transactions need to be recategorized`,
        );
      } else {
        toast.success(`Deleted ${row?.name ?? "category"}`);
      }
      load(true);
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function handleAdd(group: string) {
    if (!data) return;
    const name = newName.trim();
    const cents = parseDollarsToCents(newAmountInput) ?? 0;
    if (!name || !group.trim()) return;
    setBusy(true);
    try {
      const maxSort = data.categories.reduce((m, c) => Math.max(m, c.sortOrder ?? 0), 0);
      const res = await fetch("/api/settings/budget/zero-based/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          categoryGroup:      group.trim(),
          monthlyBudgetCents: cents,
          sortOrder:          maxSort + 1,
        }),
      });
      if (!res.ok) {
        toast.error("Couldn't add that category. Please try again.");
        return;
      }
      setNewName("");
      setNewAmountInput("");
      setNewGroupName("");
      setAddingToGroup(null);
      toast.success(`Added ${name}`);
      load(true);
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  function renderAddForm(group: string) {
    return (
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {group === "" && (
          <input
            type="text"
            value={newGroupName}
            onChange={(e) => setNewGroupName(e.target.value)}
            placeholder="Group name"
            aria-label="New group name"
            className={`${inputClass} w-36`}
          />
        )}
        <input
          type="text"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="Category name"
          aria-label="New category name"
          className={`${inputClass} flex-1 min-w-[10rem]`}
        />
        <div className="relative">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">$</span>
          <input
            type="text"
            inputMode="decimal"
            value={newAmountInput}
            onChange={(e) => setNewAmountInput(e.target.value)}
            placeholder="0"
            aria-label="Monthly budget in dollars"
            className={`${inputClass} w-28 pl-7`}
          />
        </div>
        <button
          type="button"
          onClick={() => void handleAdd(group === "" ? newGroupName : group)}
          disabled={busy}
          className={saveButtonClass}
        >
          Add
        </button>
        <button type="button" onClick={() => setAddingToGroup(null)} className={ghostButtonClass}>
          Cancel
        </button>
      </div>
    );
  }

  if (failed) {
    return (
      <MethodDashboardCard>
        <p className="text-sm text-gray-500 dark:text-ink-50/65">
          Couldn&apos;t load your budget right now.{" "}
          <button type="button" onClick={() => load(false)} className="font-semibold text-brand-green dark:text-emerald-400 hover:underline">
            Try again
          </button>
        </p>
      </MethodDashboardCard>
    );
  }

  if (!data) {
    return (
      <MethodDashboardCard role="status" aria-label="Loading your budget">
        <div className="flex items-center gap-5 mb-6">
          <div className="h-24 w-24 rounded-full bg-stone-100 dark:bg-ink-700 animate-pulse shrink-0" />
          <div className="flex-1 space-y-2">
            <div className="h-4 w-40 rounded bg-stone-100 dark:bg-ink-700 animate-pulse" />
            <div className="h-3 w-56 rounded bg-stone-100 dark:bg-ink-700 animate-pulse" />
          </div>
        </div>
        <div className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-12 rounded-xl bg-stone-100 dark:bg-ink-700 animate-pulse" style={{ animationDelay: `${i * 80}ms` }} />
          ))}
        </div>
      </MethodDashboardCard>
    );
  }

  // Completed setup but the category table is empty (Gap 7) — the summary
  // route logs the integrity hit; here we show "finish your setup" instead
  // of an all-zero budget that looks broken.
  if (data.categories.length === 0) {
    return <SetupIncompleteSection reason="missing_data" continueHref="/app/onboarding/zero-based" />;
  }

  const expected = data.monthlyIncomeCents ?? data.incomeAssignedCents;
  const incomePct = expected > 0 ? Math.min(100, Math.round((data.incomeReceivedCents / expected) * 100)) : 0;
  const R = 42;
  const C = 2 * Math.PI * R;

  const groups = new Map<string, typeof data.categories>();
  for (const c of data.categories) {
    const list = groups.get(c.group) ?? [];
    list.push(c);
    groups.set(c.group, list);
  }

  const totalBudgetedCents = data.categories.reduce((s, c) => s + c.budgetCents, 0);
  const differenceCents = data.monthlyIncomeCents !== null ? data.monthlyIncomeCents - totalBudgetedCents : null;

  return (
    <MethodDashboardCard>
      <div className="flex items-center justify-between gap-3">
        <MethodBadge>Zero-based</MethodBadge>
        <LearnMoreLink concept="zero-based" />
      </div>
      {/* Income progress ring */}
      <div className="flex items-center gap-5 mb-6">
        <svg viewBox="0 0 100 100" className="h-24 w-24 shrink-0" role="img" aria-label={`Income received ${fmtCentsRound(data.incomeReceivedCents)} of ${fmtCentsRound(expected)} expected`}>
          <circle cx="50" cy="50" r={R} fill="none" strokeWidth="10" className="stroke-stone-200 dark:stroke-ink-700" />
          <circle
            cx="50" cy="50" r={R} fill="none" strokeWidth="10" strokeLinecap="round"
            className="stroke-emerald-500"
            strokeDasharray={C}
            strokeDashoffset={C * (1 - incomePct / 100)}
            transform="rotate(-90 50 50)"
          />
          <text x="50" y="55" textAnchor="middle" className="fill-current text-brand-black dark:text-ink-50" fontSize="20" fontWeight="700">
            {incomePct}%
          </text>
        </svg>
        <div>
          <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Income This Month</h2>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mt-1">
            <strong className="text-brand-black dark:text-ink-50">{fmtCentsRound(data.incomeReceivedCents)}</strong> received
            of {fmtCentsRound(expected)} expected · every dollar assigned across {data.categories.length} categories
          </p>
        </div>
      </div>

      {/* Category list, grouped */}
      <div className="space-y-5">
        {[...groups.entries()].map(([group, cats]) => (
          <div key={group}>
            <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">{group}</p>
            <ul className="space-y-2.5">
              {cats.map((c, idx) => {
                const pct = c.budgetCents > 0 ? Math.min(100, Math.round((c.spentCents / c.budgetCents) * 100)) : 0;
                const editing = canEdit && editingId === c.id;
                return (
                  <li key={c.id}>
                    {editing ? (
                      <div className="flex flex-wrap items-center gap-2 mb-1">
                        <div className="flex flex-col">
                          <button
                            type="button"
                            onClick={() => void moveRow(c, -1)}
                            disabled={busy || idx === 0}
                            aria-label={`Move ${c.name} up`}
                            className="min-w-[44px] min-h-[22px] inline-flex items-center justify-center text-gray-300 hover:text-gray-500 disabled:opacity-30 text-[10px] leading-3"
                          >
                            ▲
                          </button>
                          <button
                            type="button"
                            onClick={() => void moveRow(c, 1)}
                            disabled={busy || idx === cats.length - 1}
                            aria-label={`Move ${c.name} down`}
                            className="min-w-[44px] min-h-[22px] inline-flex items-center justify-center text-gray-300 hover:text-gray-500 disabled:opacity-30 text-[10px] leading-3"
                          >
                            ▼
                          </button>
                        </div>
                        <input
                          type="text"
                          value={draftName}
                          onChange={(e) => setDraftName(e.target.value)}
                          aria-label="Category name"
                          className={`${inputClass} flex-1 min-w-[9rem]`}
                        />
                        <div className="relative">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">$</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={draftBudget}
                            onChange={(e) => setDraftBudget(e.target.value)}
                            aria-label={`Monthly budget for ${c.name} in dollars`}
                            className={`${inputClass} w-28 pl-7`}
                          />
                        </div>
                        <button type="button" onClick={() => void saveEdit(c)} disabled={busy} className={saveButtonClass}>
                          {busy ? "Saving…" : "Save"}
                        </button>
                        <button type="button" onClick={() => { setEditingId(null); setPendingDelete(null); }} disabled={busy} className={ghostButtonClass}>
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => void requestDelete(c)}
                          disabled={busy}
                          aria-label={`Delete ${c.name}`}
                          className="px-3 py-2 rounded-xl text-sm font-semibold text-gray-500 dark:text-ink-50/65 hover:text-rose-600 disabled:opacity-50 min-h-[40px]"
                        >
                          Delete
                        </button>
                        <BucketLinkPicker
                          method="zero_based"
                          bucketId={c.id}
                          linked={c.linkedTarget ?? null}
                          onSaved={() => load(true)}
                        />
                      </div>
                    ) : (
                      <div className="flex items-center justify-between text-sm mb-1">
                        <button
                          type="button"
                          onClick={() => setDrill({ id: c.id, name: c.name, spent: c.spentCents })}
                          aria-label={`See transactions in ${c.name}`}
                          className="flex items-center gap-2 min-w-0 text-left group/drill min-h-[28px]"
                        >
                          <span className="text-brand-black dark:text-ink-50 truncate group-hover/drill:underline">{c.name}</span>
                          {c.linkedTarget && (
                            <span
                              className="text-[11px] font-semibold px-1.5 py-0.5 rounded-full bg-brand-green/10 text-brand-green dark:bg-pine/15 dark:text-mint truncate max-w-[140px]"
                              title={`Spending here counts toward ${c.linkedTarget.name}`}
                            >
                              → {c.linkedTarget.name}
                            </span>
                          )}
                        </button>
                        <span className="flex items-center gap-2 shrink-0">
                          <span className="text-xs text-gray-500 dark:text-ink-50/65">
                            <strong className={c.remainingCents < 0 ? "text-rose-600 dark:text-rose-400" : "text-brand-black dark:text-ink-50"}>
                              {fmtCentsRound(c.spentCents)}
                            </strong>{" "}
                            of {fmtCentsRound(c.budgetCents)}
                            {" · "}
                            {c.remainingCents >= 0
                              ? `${fmtCentsRound(c.remainingCents)} left`
                              : `${fmtCentsRound(Math.abs(c.remainingCents))} over`}
                          </span>
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => startEdit(c)}
                              aria-label={`Edit ${c.name}`}
                              className="px-2 py-1 rounded-lg text-xs font-semibold text-gray-400 dark:text-ink-50/45 hover:text-brand-green dark:hover:text-mint hover:bg-brand-green/10 dark:hover:bg-pine/15 transition-colors min-h-[28px]"
                            >
                              Edit
                            </button>
                          )}
                        </span>
                      </div>
                    )}

                    {canEdit && pendingDelete?.categoryId === c.id && (
                      <div className="mt-2 mb-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 px-4 py-3 space-y-3">
                        <p className="text-sm text-amber-800 dark:text-amber-200 leading-relaxed">
                          {pendingDelete.mappedCount} transactions this month are assigned to{" "}
                          {c.name}. What should happen to them?
                        </p>
                        <label className="flex items-center gap-2 text-sm text-brand-black dark:text-ink-50">
                          <input
                            type="radio"
                            name="zb-delete-choice"
                            checked={pendingDelete.choice === "reassign"}
                            onChange={() => setPendingDelete((p) => (p ? { ...p, choice: "reassign" } : p))}
                            className="accent-brand-green"
                          />
                          Move to another category:
                          <select
                            value={pendingDelete.reassignTo}
                            onChange={(e) => setPendingDelete((p) => (p ? { ...p, reassignTo: e.target.value } : p))}
                            disabled={pendingDelete.choice !== "reassign"}
                            aria-label="Category to move transactions to"
                            className={`${inputClass} py-1.5`}
                          >
                            {sortCategoriesAlpha(data.categories.filter((r) => r.id !== c.id)).map((r) => (
                              <option key={r.id} value={r.id}>{r.name}</option>
                            ))}
                          </select>
                        </label>
                        <label className="flex items-center gap-2 text-sm text-brand-black dark:text-ink-50">
                          <input
                            type="radio"
                            name="zb-delete-choice"
                            checked={pendingDelete.choice === "orphan"}
                            onChange={() => setPendingDelete((p) => (p ? { ...p, choice: "orphan" } : p))}
                            className="accent-brand-green"
                          />
                          Leave as uncategorized
                        </label>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => void confirmDelete()}
                            disabled={busy || (pendingDelete.choice === "reassign" && !pendingDelete.reassignTo)}
                            className="px-3 py-1.5 rounded-xl text-sm font-semibold bg-red-600 text-white hover:opacity-90 transition-opacity disabled:opacity-50 min-h-[36px]"
                          >
                            Delete category
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingDelete(null)}
                            disabled={busy}
                            className="px-3 py-1.5 rounded-xl text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:bg-stone-100 dark:hover:bg-ink-750 transition-colors min-h-[36px]"
                          >
                            Keep it
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="h-2 rounded-full bg-stone-200 dark:bg-ink-700 overflow-hidden">
                      <div className={`h-full ${barColor(c.spentCents, c.budgetCents)}`} style={{ width: `${Math.max(2, pct)}%` }} />
                    </div>
                  </li>
                );
              })}
            </ul>
            {canEdit && (addingToGroup === group ? (
              renderAddForm(group)
            ) : (
              <button
                type="button"
                onClick={() => {
                  setAddingToGroup(group);
                  setNewName("");
                  setNewAmountInput("");
                }}
                className={`mt-2 ${addLinkClass}`}
              >
                + Add category
              </button>
            ))}
          </div>
        ))}

        {canEdit && (addingToGroup === "" ? (
          renderAddForm("")
        ) : (
          <button
            type="button"
            onClick={() => {
              setAddingToGroup("");
              setNewName("");
              setNewAmountInput("");
              setNewGroupName("");
            }}
            className={addLinkClass}
          >
            + Add a group
          </button>
        ))}
      </div>

      {/* Running total — advisory only; an unbalanced budget still saves. */}
      {canEdit && (
        <div className="mt-6 pt-4 border-t border-stone-100 dark:border-white/8 space-y-1">
          <div className="flex items-center justify-between text-sm">
            <p className="text-gray-500 dark:text-ink-50/65">Monthly income</p>
            <p className="font-semibold text-brand-black dark:text-ink-50">
              {data.monthlyIncomeCents !== null ? fmtCentsRound(data.monthlyIncomeCents) : "Not set"}
            </p>
          </div>
          <div className="flex items-center justify-between text-sm">
            <p className="text-gray-500 dark:text-ink-50/65">Total budgeted</p>
            <p className="font-semibold text-brand-black dark:text-ink-50">{fmtCentsRound(totalBudgetedCents)}</p>
          </div>
          {differenceCents !== null && differenceCents !== 0 && (
            <p className="text-xs text-gray-500 dark:text-ink-50/65 pt-1">
              {differenceCents > 0
                ? `You have ${fmtCentsRound(differenceCents)} left to assign.`
                : `You've over-assigned by ${fmtCentsRound(-differenceCents)}.`}
            </p>
          )}
        </div>
      )}

      {/* Unmapped transactions */}
      {data.unmapped.length > 0 && (
        <div className="mt-6 rounded-xl bg-stone-50 dark:bg-ink-750 p-4">
          <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
            Needs a category ({data.unmapped.length})
          </p>
          {assignError && (
            <p className="text-xs text-rose-600 dark:text-rose-400 mb-2" role="alert">{assignError}</p>
          )}
          <ul className="space-y-2">
            {data.unmapped.slice(0, 8).map((t) => (
              <li key={t.id} className="flex items-center gap-3 text-sm">
                <span className="flex-1 min-w-0 truncate text-brand-black dark:text-ink-50">
                  {t.merchant}
                  <span className="text-xs text-gray-400 dark:text-ink-50/45"> · {t.date}</span>
                </span>
                <span className="font-semibold text-brand-black dark:text-ink-50">{fmtCentsRound(t.amountCents)}</span>
                <label className="sr-only" htmlFor={`zb-assign-${t.id}`}>Category for {t.merchant}</label>
                <select
                  id={`zb-assign-${t.id}`}
                  defaultValue=""
                  disabled={assigning === t.id}
                  onChange={(e) => {
                    if (e.target.value) recordRecentPick("zero-based-categories", e.target.value);
                    void assign(t.id, e.target.value);
                  }}
                  className="w-40 px-2 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-xs text-brand-black dark:text-ink-50 dark:bg-ink-700 focus:outline-none focus:ring-2 focus:ring-brand-green min-h-[36px]"
                >
                  <option value="" disabled>Pick a category…</option>
                  <PickerOptions items={data.categories} kind="zero-based-categories" allLabel="All categories" />
                </select>
              </li>
            ))}
          </ul>
        </div>
      )}

      <BucketTransactionsSheet
        bucketId={drill?.id ?? null}
        fallbackName={drill?.name}
        fallbackSpentCents={drill?.spent}
        onClose={() => setDrill(null)}
      />
    </MethodDashboardCard>
  );
}
