"use client";

/**
 * Collapsible contribution / payment history for a goal or debt.
 *
 * Lazy-loads the ledger from the parent's GET endpoint the first time it's
 * expanded (so the Goals & Debts page doesn't pay for N ledger queries on
 * every render), and supports inline edit + delete of individual entries.
 *
 * Goal mode:
 *   GET    /api/goals/<id>                         → { contributions: [...] }
 *   PATCH  /api/goals/<id>/contribute/<entryId>    → { amount, note }
 *   DELETE /api/goals/<id>/contribute/<entryId>
 *
 * Debt mode:
 *   GET    /api/debts/<id>                          → { payments: [...] }
 *   PATCH  /api/debts/<id>/pay/<entryId>            → { amount, note }
 *   DELETE /api/debts/<id>/pay/<entryId>
 *
 * Linked goals/debts have no manual ledger; the parent only renders this for
 * unlinked ones, but an empty history renders a friendly empty state anyway.
 */

import { startTransition, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Skeleton } from "@/components/ui/skeleton";

type Entry = { id: string; amount_cents: number; note: string | null; at: string };

type RawGoalEntry = { id: string; amount_cents: number; note: string | null; contributed_at: string };
type RawDebtEntry = { id: string; amount_cents: number; note: string | null; paid_at: string };

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}
function fmtDate(iso: string) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export default function LedgerHistory({
  kind, id,
}: {
  kind: "goal" | "debt";
  id:   string;
}) {
  const router = useRouter();
  const [open, setOpen]       = useState(false);
  const [loaded, setLoaded]   = useState(false);
  const [loading, setLoading] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [editId, setEditId]   = useState<string | null>(null);
  const [editVal, setEditVal] = useState("");
  const [editNote, setEditNote] = useState("");
  const [busyId, setBusyId]   = useState<string | null>(null);

  const isGoal   = kind === "goal";
  const verb     = isGoal ? "contribution" : "payment";
  const getUrl   = isGoal ? `/api/goals/${id}` : `/api/debts/${id}`;
  const entryUrl = (entryId: string) =>
    isGoal ? `/api/goals/${id}/contribute/${entryId}` : `/api/debts/${id}/pay/${entryId}`;

  async function load() {
    setLoading(true);
    try {
      const res = await fetch(getUrl);
      if (!res.ok) throw new Error("Could not load history");
      const data = await res.json() as { contributions?: RawGoalEntry[]; payments?: RawDebtEntry[] };
      const rows: Entry[] = isGoal
        ? (data.contributions ?? []).map((c) => ({ id: c.id, amount_cents: c.amount_cents, note: c.note, at: c.contributed_at }))
        : (data.payments ?? []).map((p) => ({ id: p.id, amount_cents: p.amount_cents, note: p.note, at: p.paid_at }));
      setEntries(rows);
      setLoaded(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load history");
    } finally {
      setLoading(false);
    }
  }

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && !loaded && !loading) void load();
  }

  function startEdit(e: Entry) {
    setEditId(e.id);
    setEditVal((e.amount_cents / 100).toFixed(2));
    setEditNote(e.note ?? "");
  }

  async function saveEdit(entryId: string) {
    const dollars = parseFloat(editVal);
    if (isNaN(dollars) || dollars === 0) {
      toast.error("Enter a non-zero amount");
      return;
    }
    const amount = Math.round(dollars * 100);
    setBusyId(entryId);
    try {
      const res = await fetch(entryUrl(entryId), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount, note: editNote.trim() || null }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(data.error ?? `Could not update ${verb}`);
      }
      setEntries((prev) => prev.map((e) =>
        e.id === entryId ? { ...e, amount_cents: amount, note: editNote.trim() || null } : e,
      ));
      setEditId(null);
      toast.success(`${isGoal ? "Contribution" : "Payment"} updated`);
      startTransition(() => router.refresh());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Could not update ${verb}`);
    } finally {
      setBusyId(null);
    }
  }

  async function remove(entryId: string) {
    if (!confirm(`Delete this ${verb}?`)) return;
    setBusyId(entryId);
    try {
      const res = await fetch(entryUrl(entryId), { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(data.error ?? `Could not delete ${verb}`);
      }
      setEntries((prev) => prev.filter((e) => e.id !== entryId));
      toast.success(`${isGoal ? "Contribution" : "Payment"} deleted`);
      startTransition(() => router.refresh());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Could not delete ${verb}`);
    } finally {
      setBusyId(null);
    }
  }

  const panelId = `${kind}-history-${id}`;

  return (
    <div className="mt-1">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={panelId}
        className="flex items-center gap-1 text-xs font-semibold text-gray-500 dark:text-ink-50/65 hover:text-brand-green transition-colors"
      >
        <svg
          className={`w-3 h-3 transition-transform ${open ? "rotate-90" : ""}`}
          fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
        </svg>
        History
      </button>

      {open && (
        <div id={panelId} className="mt-2 rounded-xl border border-stone-200 dark:border-white/5 overflow-hidden">
          {loading ? (
            <div role="status" aria-busy="true" aria-label="Loading history" className="divide-y divide-stone-100 dark:divide-white/8">
              {[0, 1].map((i) => (
                <div key={i} className="px-4 py-2.5 flex items-center justify-between">
                  <Skeleton className="h-3 w-28" rounded="sm" tone="subtle" delay={i * 80} />
                  <Skeleton className="h-3 w-14" rounded="sm" tone="subtle" delay={i * 80} />
                </div>
              ))}
            </div>
          ) : entries.length === 0 ? (
            <p className="px-4 py-3 text-xs text-gray-400 dark:text-ink-50/50">
              No manual {verb}s logged yet.
            </p>
          ) : (
            <ul className="divide-y divide-stone-100 dark:divide-white/8">
              {entries.map((e) => {
                const isPositive = e.amount_cents >= 0;
                // For goals a positive amount is money in; for debts a positive
                // amount is a payment (good). Both render positive as green.
                return (
                  <li key={e.id} className="px-4 py-2.5 text-xs">
                    {editId === e.id ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="relative">
                          <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400" aria-hidden="true">$</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={editVal}
                            onChange={(ev) => setEditVal(ev.target.value)}
                            aria-label={`Edit ${verb} amount`}
                            className="w-28 pl-5 pr-2 py-1 border border-stone-200 dark:border-white/5 rounded-lg text-brand-black dark:text-ink-50 bg-white dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green"
                          />
                        </div>
                        <input
                          type="text"
                          maxLength={200}
                          value={editNote}
                          placeholder="Note (optional)"
                          onChange={(ev) => setEditNote(ev.target.value)}
                          aria-label={`Edit ${verb} note`}
                          className="flex-1 min-w-[120px] px-2 py-1 border border-stone-200 dark:border-white/5 rounded-lg text-brand-black dark:text-ink-50 bg-white dark:bg-ink-750 focus:outline-none focus:ring-2 focus:ring-brand-green"
                        />
                        <button
                          type="button"
                          onClick={() => saveEdit(e.id)}
                          disabled={busyId === e.id}
                          className="px-2.5 py-1 font-semibold bg-brand-green dark:bg-pine-deep text-white rounded-lg hover:bg-emerald-800 dark:hover:bg-evergreen transition-colors disabled:opacity-50"
                        >
                          {busyId === e.id ? "Saving…" : "Save"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditId(null)}
                          className="px-2 py-1 text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 rounded-lg"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className={`font-semibold ${isPositive ? "text-brand-green" : "text-rose-500"}`}>
                            {isPositive ? "+" : "−"}{fmt(Math.abs(e.amount_cents))}
                          </span>
                          <span className="text-gray-400 dark:text-ink-50/50 ml-2">{fmtDate(e.at)}</span>
                          {e.note && <span className="text-gray-500 dark:text-ink-50/65 ml-2 truncate">· {e.note}</span>}
                        </div>
                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => startEdit(e)}
                            disabled={busyId === e.id}
                            aria-label={`Edit ${verb} of ${fmt(Math.abs(e.amount_cents))}`}
                            className="p-1.5 text-gray-300 dark:text-ink-50/40 hover:text-brand-green rounded-lg hover:bg-stone-100 dark:hover:bg-ink-750 transition-colors disabled:opacity-30"
                          >
                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>
                          </button>
                          <button
                            type="button"
                            onClick={() => remove(e.id)}
                            disabled={busyId === e.id}
                            aria-label={`Delete ${verb} of ${fmt(Math.abs(e.amount_cents))}`}
                            className="p-1.5 text-gray-300 dark:text-ink-50/40 hover:text-rose-500 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors disabled:opacity-30"
                          >
                            {busyId === e.id
                              ? <span className="w-3.5 h-3.5 border-2 border-rose-300 border-t-rose-500 rounded-full animate-spin inline-block" aria-hidden="true" />
                              : <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>}
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
