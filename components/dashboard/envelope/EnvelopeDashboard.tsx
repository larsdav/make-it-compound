"use client";

/**
 * Envelope dashboard view — rendered on /app when the user's resolved budget
 * method is envelope with a completed setup. Method-specific UI lives under
 * components/dashboard/envelope/ (one folder per method — CLAUDE.md rule).
 *
 * Self-fetches GET /api/envelope/summary, which is also the LAZY MONTH-ROLL
 * trigger (materializes the month's carry snapshots) and runs the lazy
 * Workers-AI mapping pass — both can take a moment, so they stay off the RSC
 * hot path behind this skeleton. Each envelope row shows the spend-down bar
 * against funded + carry, with a carry chip (green surplus / red deficit —
 * strict semantics, a negative carry follows you in).
 *
 * With `canEdit` (the /app/budget render, owner only — partners and the home
 * dashboard stay read-only) each row carries inline Edit (rename + monthly
 * funding; funding changes apply from NEXT month — the current month's ledger
 * snapshot is frozen) and Archive (soft delete — history and mappings kept),
 * and the header carries "+ Add envelope". This replaced the separate
 * budget-targets editor section (2026-06-12); the endpoints are unchanged.
 */

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { fmtCentsRound } from "@/lib/format";
import SetupIncompleteSection from "@/components/errors/SetupIncompleteSection";
import PickerOptions from "@/components/app/PickerOptions";
import { recordRecentPick } from "@/lib/ui/category-sort";
import { useTargetsSavedListener } from "@/components/budget/targets/targets-refresh";
import { parseDollarsToCents, centsToDollarInput } from "@/components/budget/targets/currency";
import BucketLinkPicker from "@/components/budget/targets/BucketLinkPicker";
import BucketTransactionsSheet from "@/components/budget/BucketTransactionsSheet";
import { MethodDashboardCard, MethodBadge } from "@/components/dashboard/MethodDashboardCard";
import LearnMoreLink from "@/components/ui/LearnMoreLink";
import type { EnvelopeSummaryResponse } from "@/schemas/api/responses";

function barColor(spent: number, available: number): string {
  if (available <= 0) return "bg-rose-500";
  const ratio = spent / available;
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

export default function EnvelopeDashboard({ canEdit = false }: { canEdit?: boolean }) {
  const [data, setData] = useState<EnvelopeSummaryResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [assigning, setAssigning] = useState<string | null>(null);
  const [assignError, setAssignError] = useState<string | null>(null);
  // Drill-down: which envelope's transactions are open in the slide-over.
  const [drill, setDrill] = useState<{ id: string; name: string; spent: number } | null>(null);

  // Inline editing (canEdit only).
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftFunding, setDraftFunding] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [newName, setNewName] = useState("");
  const [newFunding, setNewFunding] = useState("");
  const [adding, setAdding] = useState(false);

  const load = useCallback((skipMapping: boolean) => {
    fetch(`/api/envelope/summary${skipMapping ? "?map=0" : ""}`)
      .then((r) => (r.ok ? (r.json() as Promise<EnvelopeSummaryResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => { setData(d); setFailed(false); })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => { load(false); }, [load]);

  // Income edits (the income card on /app/budget) broadcast a saved event —
  // refetch so the rows reconcile.
  useTargetsSavedListener(useCallback(() => load(true), [load]));

  async function assign(transactionId: string, envelopeId: string) {
    if (!envelopeId || !data) return;
    const txn = data.unmapped.find((t) => t.id === transactionId);
    if (!txn) return;
    // Optimistic: move the transaction into the envelope immediately; the
    // post-success reload reconciles with server truth and a failure
    // restores the snapshot (2026-06-12 audit — Gap 14 §4.1).
    const previous = data;
    setAssignError(null);
    setAssigning(transactionId);
    setData({
      ...data,
      unmapped: data.unmapped.filter((t) => t.id !== transactionId),
      envelopes: data.envelopes.map((e) =>
        e.id === envelopeId
          ? { ...e, spentCents: e.spentCents + txn.amountCents, remainingCents: e.remainingCents - txn.amountCents }
          : e,
      ),
    });
    try {
      const res = await fetch("/api/envelope/mappings", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ transactionId, envelopeId }),
      });
      if (!res.ok) throw new Error(String(res.status));
      load(true);
    } catch {
      setData(previous);
      setAssignError("Couldn't save that envelope — try again.");
    } finally {
      setAssigning(null);
    }
  }

  function startEdit(e: EnvelopeSummaryResponse["envelopes"][number]) {
    setEditingId(e.id);
    setDraftName(e.name);
    setDraftFunding(centsToDollarInput(e.monthlyFundingCents ?? e.fundedCents));
  }

  async function saveEdit(envelope: EnvelopeSummaryResponse["envelopes"][number]) {
    const name = draftName.trim();
    const cents = parseDollarsToCents(draftFunding);
    if (!name) { toast.error("Give the envelope a name"); return; }
    if (cents === null) { toast.error("Enter a valid dollar amount"); return; }
    setBusyId(envelope.id);
    try {
      const res = await fetch(`/api/settings/budget/envelope/envelopes/${envelope.id}`, {
        method:  "PATCH",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ name, monthlyFundingCents: cents }),
      });
      if (!res.ok) {
        toast.error("Couldn't save that envelope. Please try again.");
        return;
      }
      toast.success(
        cents !== (envelope.monthlyFundingCents ?? envelope.fundedCents)
          ? "Envelope updated — new funding starts next month"
          : "Envelope updated",
      );
      setEditingId(null);
      load(true);
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setBusyId(null);
    }
  }

  async function archiveEnvelope(envelope: EnvelopeSummaryResponse["envelopes"][number]) {
    if (!window.confirm(
      `Archive "${envelope.name}"? Its history and transaction assignments are kept — it just stops being funded and disappears from your active list.`,
    )) return;
    setBusyId(envelope.id);
    try {
      const res = await fetch(`/api/settings/budget/envelope/envelopes/${envelope.id}`, { method: "DELETE" });
      if (!res.ok) {
        toast.error("Couldn't archive that envelope. Please try again.");
        return;
      }
      toast.success("Envelope archived");
      if (editingId === envelope.id) setEditingId(null);
      load(true);
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setBusyId(null);
    }
  }

  async function addEnvelope() {
    const name = newName.trim();
    const cents = parseDollarsToCents(newFunding);
    if (!name) { toast.error("Give the envelope a name"); return; }
    if (cents === null) { toast.error("Enter a valid dollar amount"); return; }
    setAdding(true);
    try {
      const res = await fetch("/api/settings/budget/envelope/envelopes", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ name, monthlyFundingCents: cents }),
      });
      if (!res.ok) {
        toast.error("Couldn't add that envelope. Please try again.");
        return;
      }
      setNewName("");
      setNewFunding("");
      setShowAdd(false);
      toast.success("Envelope added");
      load(true);
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setAdding(false);
    }
  }

  if (failed) {
    return (
      <MethodDashboardCard>
        <p className="text-sm text-gray-500 dark:text-ink-50/65">
          Couldn&apos;t load your envelopes right now.{" "}
          <button type="button" onClick={() => load(false)} className="font-semibold text-brand-green dark:text-emerald-400 hover:underline">
            Try again
          </button>
        </p>
      </MethodDashboardCard>
    );
  }

  if (!data) {
    return (
      <MethodDashboardCard role="status" aria-label="Loading your envelopes">
        <div className="space-y-2 mb-6">
          <div className="h-4 w-44 rounded bg-stone-100 dark:bg-ink-700 animate-pulse" />
          <div className="h-3 w-60 rounded bg-stone-100 dark:bg-ink-700 animate-pulse" />
        </div>
        <div className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-12 rounded-xl bg-stone-100 dark:bg-ink-700 animate-pulse" style={{ animationDelay: `${i * 80}ms` }} />
          ))}
        </div>
      </MethodDashboardCard>
    );
  }

  // Completed setup but no envelopes (Gap 7) — show "finish your setup"
  // instead of an empty section that looks broken.
  if (data.envelopes.length === 0) {
    return <SetupIncompleteSection reason="missing_data" continueHref="/app/onboarding/envelope" />;
  }

  const totalAvailable = data.envelopes.reduce((s, e) => s + e.availableCents, 0);
  const totalRemaining = data.envelopes.reduce((s, e) => s + e.remainingCents, 0);

  return (
    <MethodDashboardCard>
      <div className="flex items-center justify-between gap-3">
        <MethodBadge>Envelopes</MethodBadge>
        <LearnMoreLink concept="envelope" />
      </div>
      {/* Month rollup */}
      <div className="mb-6 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Your envelopes this month</h2>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 mt-1">
            <strong className={totalRemaining < 0 ? "text-rose-600 dark:text-rose-400" : "text-brand-black dark:text-ink-50"}>
              {fmtCentsRound(totalRemaining)}
            </strong>{" "}
            left across {data.envelopes.length} envelopes · {fmtCentsRound(totalAvailable)} available
            ({fmtCentsRound(data.fundedTotalCents)} funded{totalAvailable !== data.fundedTotalCents ? " + carry" : ""})
          </p>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={() => setShowAdd((s) => !s)}
            aria-expanded={showAdd}
            className="shrink-0 px-3 py-2 rounded-xl text-sm font-semibold text-brand-green dark:text-mint hover:bg-brand-green/10 dark:hover:bg-pine/15 transition-colors min-h-[40px]"
          >
            + Add envelope
          </button>
        )}
      </div>

      {/* Add form */}
      {canEdit && showAdd && (
        <div className="mb-5 rounded-xl bg-stone-50 dark:bg-ink-750 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="env-new-name" className="sr-only">New envelope name</label>
            <input
              id="env-new-name"
              placeholder="Envelope name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className={`${inputClass} flex-1 min-w-[140px]`}
            />
            <label htmlFor="env-new-funding" className="sr-only">Monthly funding in dollars</label>
            <input
              id="env-new-funding"
              inputMode="decimal"
              placeholder="$ / month"
              value={newFunding}
              onChange={(e) => setNewFunding(e.target.value)}
              className={`${inputClass} w-28`}
            />
            <button
              type="button"
              onClick={() => void addEnvelope()}
              disabled={adding || !newName.trim() || !newFunding.trim()}
              className={saveButtonClass}
            >
              {adding ? "Adding…" : "Add"}
            </button>
            <button type="button" onClick={() => setShowAdd(false)} className={ghostButtonClass}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Envelope rows */}
      <ul className="space-y-3">
        {data.envelopes.map((e) => {
          const pct = e.availableCents > 0 ? Math.min(100, Math.round((e.spentCents / e.availableCents) * 100)) : 100;
          const editing = canEdit && editingId === e.id;
          return (
            <li key={e.id}>
              {editing ? (
                <div className="flex flex-wrap items-center gap-2 mb-1">
                  <label htmlFor={`env-name-${e.id}`} className="sr-only">Envelope name</label>
                  <input
                    id={`env-name-${e.id}`}
                    value={draftName}
                    onChange={(ev) => setDraftName(ev.target.value)}
                    className={`${inputClass} flex-1 min-w-[140px]`}
                  />
                  <label htmlFor={`env-funding-${e.id}`} className="sr-only">Monthly funding in dollars</label>
                  <input
                    id={`env-funding-${e.id}`}
                    inputMode="decimal"
                    value={draftFunding}
                    onChange={(ev) => setDraftFunding(ev.target.value)}
                    aria-label={`Monthly funding for ${e.name}`}
                    className={`${inputClass} w-28`}
                  />
                  <button
                    type="button"
                    onClick={() => void saveEdit(e)}
                    disabled={busyId === e.id}
                    className={saveButtonClass}
                  >
                    {busyId === e.id ? "Saving…" : "Save"}
                  </button>
                  <button type="button" onClick={() => setEditingId(null)} disabled={busyId === e.id} className={ghostButtonClass}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void archiveEnvelope(e)}
                    disabled={busyId === e.id}
                    className="px-3 py-2 rounded-xl text-sm font-semibold text-gray-500 dark:text-ink-50/65 hover:text-rose-600 disabled:opacity-50 min-h-[40px]"
                  >
                    Archive
                  </button>
                  <p className="basis-full text-xs text-gray-500 dark:text-ink-50/65">
                    Funding changes start next month — this month&apos;s envelope keeps the amount it opened with.
                  </p>
                  <BucketLinkPicker
                    method="envelope"
                    bucketId={e.id}
                    linked={e.linkedTarget ?? null}
                    onSaved={() => load(true)}
                  />
                </div>
              ) : (
                <div className="flex items-center justify-between text-sm mb-1">
                  <button
                    type="button"
                    onClick={() => setDrill({ id: e.id, name: e.name, spent: e.spentCents })}
                    aria-label={`See transactions in ${e.name}`}
                    className="flex items-center gap-2 min-w-0 text-left group/drill min-h-[28px]"
                  >
                    <span className="text-brand-black dark:text-ink-50 truncate group-hover/drill:underline">{e.name}</span>
                    {e.carryInCents !== 0 && (
                      <span
                        className={`text-[11px] font-semibold px-1.5 py-0.5 rounded-full ${
                          e.carryInCents > 0
                            ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-400"
                            : "bg-rose-100 text-rose-700 dark:bg-rose-400/15 dark:text-rose-400"
                        }`}
                        title={e.carryInCents > 0 ? "Carried in from last month" : "Overspent last month — carried in"}
                      >
                        {e.carryInCents > 0 ? "+" : "−"}{fmtCentsRound(Math.abs(e.carryInCents))} carried
                      </span>
                    )}
                    {e.linkedTarget && (
                      <span
                        className="text-[11px] font-semibold px-1.5 py-0.5 rounded-full bg-brand-green/10 text-brand-green dark:bg-pine/15 dark:text-mint truncate max-w-[140px]"
                        title={`Spending here counts toward ${e.linkedTarget.name}`}
                      >
                        → {e.linkedTarget.name}
                      </span>
                    )}
                  </button>
                  <span className="flex items-center gap-2 shrink-0">
                    <span className="text-xs text-gray-500 dark:text-ink-50/65">
                      <strong className={e.remainingCents < 0 ? "text-rose-600 dark:text-rose-400" : "text-brand-black dark:text-ink-50"}>
                        {fmtCentsRound(e.spentCents)}
                      </strong>{" "}
                      of {fmtCentsRound(e.availableCents)}
                      {" · "}
                      {e.remainingCents >= 0
                        ? `${fmtCentsRound(e.remainingCents)} left`
                        : `${fmtCentsRound(Math.abs(e.remainingCents))} over`}
                    </span>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => startEdit(e)}
                        aria-label={`Edit ${e.name}`}
                        className="px-2 py-1 rounded-lg text-xs font-semibold text-gray-400 dark:text-ink-50/45 hover:text-brand-green dark:hover:text-mint hover:bg-brand-green/10 dark:hover:bg-pine/15 transition-colors min-h-[28px]"
                      >
                        Edit
                      </button>
                    )}
                  </span>
                </div>
              )}
              <div className="h-2 rounded-full bg-stone-200 dark:bg-ink-700 overflow-hidden">
                <div className={`h-full ${barColor(e.spentCents, e.availableCents)}`} style={{ width: `${Math.max(2, pct)}%` }} />
              </div>
            </li>
          );
        })}
      </ul>

      {/* Unmapped transactions */}
      {data.unmapped.length > 0 && (
        <div className="mt-6 rounded-xl bg-stone-50 dark:bg-ink-750 p-4">
          <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
            Needs an envelope ({data.unmapped.length})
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
                <label className="sr-only" htmlFor={`env-assign-${t.id}`}>Envelope for {t.merchant}</label>
                <select
                  id={`env-assign-${t.id}`}
                  defaultValue=""
                  disabled={assigning === t.id}
                  onChange={(e) => {
                    if (e.target.value) recordRecentPick("envelopes", e.target.value);
                    void assign(t.id, e.target.value);
                  }}
                  className="w-40 px-2 py-2 border border-stone-200 dark:border-white/5 rounded-xl text-xs text-brand-black dark:text-ink-50 dark:bg-ink-700 focus:outline-none focus:ring-2 focus:ring-brand-green min-h-[36px]"
                >
                  <option value="" disabled>Pick an envelope…</option>
                  <PickerOptions items={data.envelopes} kind="envelopes" allLabel="All envelopes" />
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
