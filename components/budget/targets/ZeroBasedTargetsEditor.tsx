"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { fmtCentsRound } from "@/lib/format";
import { parseDollarsToCents, centsToDollarInput } from "./currency";
import { notifyTargetsSaved } from "./targets-refresh";

interface CategoryRow {
  id: string;
  name: string;
  group: string;
  budgetInput: string;
  savedName: string;
  savedBudgetCents: number;
  spentCents: number;
  sortOrder: number;
}

interface PendingDelete {
  categoryId: string;
  mappedCount: number;
  choice: "reassign" | "orphan";
  reassignTo: string;
}

const inputClass =
  "px-3 py-2 rounded-xl border border-stone-200 dark:border-white/8 bg-white dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green dark:focus:ring-pine";

/**
 * Zero-based category editor (Gap 13): one full-page list grouped by
 * category group with inline auto-save (PATCH on blur), immediate add and
 * delete, and the soft-delete orphan flow — deleting a category with
 * current-month transactions asks whether to move them or leave them
 * uncategorized (the dashboard then surfaces them for review).
 *
 * Unlike onboarding, an unbalanced budget saves fine — the running total at
 * the bottom is advisory ("$X left to assign" / "over-assigned by $X").
 */
export default function ZeroBasedTargetsEditor({
  monthlyIncomeCents,
  initialCategories,
}: {
  monthlyIncomeCents: number | null;
  initialCategories: {
    id: string;
    name: string;
    group: string;
    monthlyBudgetCents: number;
    sortOrder: number;
    spentCents: number;
  }[];
}) {
  const [rows, setRows] = useState<CategoryRow[]>(
    initialCategories.map((c) => ({
      id:               c.id,
      name:             c.name,
      group:            c.group,
      budgetInput:      centsToDollarInput(c.monthlyBudgetCents),
      savedName:        c.name,
      savedBudgetCents: c.monthlyBudgetCents,
      spentCents:       c.spentCents,
      sortOrder:        c.sortOrder,
    })),
  );
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [addingToGroup, setAddingToGroup] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newAmountInput, setNewAmountInput] = useState("");
  const [newGroupName, setNewGroupName] = useState("");
  const [busy, setBusy] = useState(false);

  const groups = useMemo(() => {
    const order: string[] = [];
    for (const r of rows) if (!order.includes(r.group)) order.push(r.group);
    return order;
  }, [rows]);

  const totalBudgetedCents = rows.reduce((sum, r) => sum + (parseDollarsToCents(r.budgetInput) ?? r.savedBudgetCents), 0);
  const differenceCents = monthlyIncomeCents !== null ? monthlyIncomeCents - totalBudgetedCents : null;

  function patchRow(id: string, patch: Partial<CategoryRow>) {
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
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
      notifyTargetsSaved();
      return true;
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
      return false;
    }
  }

  async function handleNameBlur(row: CategoryRow) {
    const name = row.name.trim();
    if (!name || name === row.savedName) {
      if (!name) patchRow(row.id, { name: row.savedName });
      return;
    }
    if (await savePatch(row.id, { name })) {
      patchRow(row.id, { savedName: name });
    } else {
      patchRow(row.id, { name: row.savedName });
    }
  }

  async function handleBudgetBlur(row: CategoryRow) {
    const cents = parseDollarsToCents(row.budgetInput);
    if (cents === null) {
      patchRow(row.id, { budgetInput: centsToDollarInput(row.savedBudgetCents) });
      return;
    }
    if (cents === row.savedBudgetCents) return;
    if (await savePatch(row.id, { monthlyBudgetCents: cents })) {
      patchRow(row.id, { savedBudgetCents: cents, budgetInput: centsToDollarInput(cents) });
    } else {
      patchRow(row.id, { budgetInput: centsToDollarInput(row.savedBudgetCents) });
    }
  }

  async function moveRow(row: CategoryRow, direction: -1 | 1) {
    const groupRows = rows.filter((r) => r.group === row.group);
    const idx = groupRows.findIndex((r) => r.id === row.id);
    const swapWith = groupRows[idx + direction];
    if (!swapWith) return;
    const a = { ...row, sortOrder: swapWith.sortOrder };
    const b = { ...swapWith, sortOrder: row.sortOrder };
    setRows((rs) =>
      rs
        .map((r) => (r.id === a.id ? a : r.id === b.id ? b : r))
        .sort((x, y) => x.sortOrder - y.sortOrder),
    );
    await savePatch(a.id, { sortOrder: a.sortOrder });
    await savePatch(b.id, { sortOrder: b.sortOrder });
  }

  async function handleAdd(group: string) {
    const name = newName.trim();
    const cents = parseDollarsToCents(newAmountInput) ?? 0;
    if (!name || !group.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/settings/budget/zero-based/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          categoryGroup:      group.trim(),
          monthlyBudgetCents: cents,
          sortOrder:          rows.length > 0 ? Math.max(...rows.map((r) => r.sortOrder)) + 1 : 0,
        }),
      });
      if (!res.ok) {
        toast.error("Couldn't add that category. Please try again.");
        return;
      }
      const data = (await res.json()) as { id: string };
      setRows((rs) => [
        ...rs,
        {
          id:               data.id,
          name,
          group:            group.trim(),
          budgetInput:      centsToDollarInput(cents),
          savedName:        name,
          savedBudgetCents: cents,
          spentCents:       0,
          sortOrder:        rs.length > 0 ? Math.max(...rs.map((r) => r.sortOrder)) + 1 : 0,
        },
      ]);
      setNewName("");
      setNewAmountInput("");
      setNewGroupName("");
      setAddingToGroup(null);
      notifyTargetsSaved();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function requestDelete(row: CategoryRow) {
    setBusy(true);
    try {
      const res = await fetch(`/api/settings/budget/zero-based/categories/${row.id}`, { method: "DELETE" });
      if (res.ok) {
        setRows((rs) => rs.filter((r) => r.id !== row.id));
        toast.success(`Deleted ${row.savedName}`);
        notifyTargetsSaved();
        return;
      }
      const data = (await res.json().catch(() => null)) as { code?: string; count?: number } | null;
      if (res.status === 409 && data?.code === "transactions_mapped") {
        const fallback = rows.find((r) => r.id !== row.id);
        setPendingDelete({
          categoryId:  row.id,
          mappedCount: data.count ?? 0,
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
    if (!pendingDelete) return;
    const row = rows.find((r) => r.id === pendingDelete.categoryId);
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
      const data = (await res.json()) as { transactionsRemapped: number; transactionsOrphaned: number };
      setRows((rs) => rs.filter((r) => r.id !== pendingDelete.categoryId));
      setPendingDelete(null);
      notifyTargetsSaved();
      if (data.transactionsOrphaned > 0) {
        toast.success(
          `Deleted ${row?.savedName ?? "category"} — ${data.transactionsOrphaned} transactions need to be recategorized`,
        );
      } else {
        toast.success(`Deleted ${row?.savedName ?? "category"}`);
      }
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
          className="px-3 py-2 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:opacity-90 transition-opacity disabled:opacity-50 min-h-[40px]"
        >
          Add
        </button>
        <button
          type="button"
          onClick={() => setAddingToGroup(null)}
          className="px-3 py-2 rounded-xl text-sm font-semibold text-gray-600 dark:text-ink-50/80 hover:bg-stone-100 dark:hover:bg-ink-750 transition-colors min-h-[40px]"
        >
          Cancel
        </button>
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
      <p className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">Categories</p>
      <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-4 leading-relaxed">
        Changes save automatically. Spending shown is for this month.
      </p>

      <div className="space-y-6">
        {groups.map((group) => (
          <div key={group}>
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">{group}</p>
            <ul className="space-y-2">
              {rows.filter((r) => r.group === group).map((row, idx, groupRows) => (
                <li key={row.id}>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex flex-col">
                      <button
                        type="button"
                        onClick={() => void moveRow(row, -1)}
                        disabled={idx === 0}
                        aria-label={`Move ${row.savedName} up`}
                        className="text-gray-300 hover:text-gray-500 disabled:opacity-30 text-[10px] leading-3 px-1"
                      >
                        ▲
                      </button>
                      <button
                        type="button"
                        onClick={() => void moveRow(row, 1)}
                        disabled={idx === groupRows.length - 1}
                        aria-label={`Move ${row.savedName} down`}
                        className="text-gray-300 hover:text-gray-500 disabled:opacity-30 text-[10px] leading-3 px-1"
                      >
                        ▼
                      </button>
                    </div>
                    <input
                      type="text"
                      value={row.name}
                      onChange={(e) => patchRow(row.id, { name: e.target.value })}
                      onBlur={() => void handleNameBlur(row)}
                      aria-label="Category name"
                      className={`${inputClass} flex-1 min-w-[9rem]`}
                    />
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">$</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={row.budgetInput}
                        onChange={(e) => patchRow(row.id, { budgetInput: e.target.value })}
                        onBlur={() => void handleBudgetBlur(row)}
                        aria-label={`Monthly budget for ${row.savedName} in dollars`}
                        className={`${inputClass} w-28 pl-7`}
                      />
                    </div>
                    <p className="w-28 text-right text-xs text-gray-500 dark:text-ink-50/65">
                      {fmtCentsRound(row.spentCents)} spent
                    </p>
                    <button
                      type="button"
                      onClick={() => void requestDelete(row)}
                      disabled={busy}
                      aria-label={`Delete ${row.savedName}`}
                      className="w-10 h-10 rounded-xl text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors disabled:opacity-50"
                    >
                      ✕
                    </button>
                  </div>

                  {pendingDelete?.categoryId === row.id && (
                    <div className="mt-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 px-4 py-3 space-y-3">
                      <p className="text-sm text-amber-800 dark:text-amber-200 leading-relaxed">
                        {pendingDelete.mappedCount} transactions this month are assigned to{" "}
                        {row.savedName}. What should happen to them?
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
                          {rows.filter((r) => r.id !== row.id).map((r) => (
                            <option key={r.id} value={r.id}>{r.savedName}</option>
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
                </li>
              ))}
            </ul>
            {addingToGroup === group ? (
              renderAddForm(group)
            ) : (
              <button
                type="button"
                onClick={() => {
                  setAddingToGroup(group);
                  setNewName("");
                  setNewAmountInput("");
                }}
                className="mt-2 px-3 py-1.5 rounded-xl text-sm font-semibold text-brand-green dark:text-mint hover:bg-brand-green/10 dark:hover:bg-pine/15 transition-colors min-h-[36px]"
              >
                + Add category
              </button>
            )}
          </div>
        ))}

        {addingToGroup === "" ? (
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
            className="px-3 py-1.5 rounded-xl text-sm font-semibold text-brand-green dark:text-mint hover:bg-brand-green/10 dark:hover:bg-pine/15 transition-colors min-h-[36px]"
          >
            + Add a group
          </button>
        )}
      </div>

      {/* Running total — advisory only; an unbalanced budget still saves. */}
      <div className="mt-6 pt-4 border-t border-stone-100 dark:border-white/8 space-y-1">
        <div className="flex items-center justify-between text-sm">
          <p className="text-gray-500 dark:text-ink-50/65">Monthly income</p>
          <p className="font-semibold text-brand-black dark:text-ink-50">
            {monthlyIncomeCents !== null ? fmtCentsRound(monthlyIncomeCents) : "Not set"}
          </p>
        </div>
        <div className="flex items-center justify-between text-sm">
          <p className="text-gray-500 dark:text-ink-50/65">Total budgeted</p>
          <p className="font-semibold text-brand-black dark:text-ink-50">{fmtCentsRound(totalBudgetedCents)}</p>
        </div>
        {differenceCents !== null && (
          <div className="flex items-center justify-between text-sm">
            <p className="text-gray-500 dark:text-ink-50/65">Difference</p>
            <p
              className={`font-bold ${
                differenceCents === 0
                  ? "text-brand-green dark:text-mint"
                  : differenceCents > 0
                    ? "text-amber-700 dark:text-brand-gold-light"
                    : "text-red-600 dark:text-red-400"
              }`}
            >
              {fmtCentsRound(differenceCents)}
            </p>
          </div>
        )}
        {differenceCents !== null && differenceCents !== 0 && (
          <p className="text-xs text-gray-500 dark:text-ink-50/65 pt-1">
            {differenceCents > 0
              ? `You have ${fmtCentsRound(differenceCents)} left to assign.`
              : `You've over-assigned by ${fmtCentsRound(-differenceCents)}.`}
          </p>
        )}
      </div>
    </div>
  );
}
