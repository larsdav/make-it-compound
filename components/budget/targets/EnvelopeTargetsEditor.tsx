"use client";

import { useState } from "react";
import { toast } from "sonner";
import { fmtCentsRound } from "@/lib/format";
import { parseDollarsToCents, centsToDollarInput } from "./currency";
import { notifyTargetsSaved } from "./targets-refresh";

interface EnvelopeDraft {
  id: string;
  name: string;
  fundingInput: string;
  savedName: string;
  savedFundingCents: number;
}

const inputClass =
  "w-full px-3 py-2 rounded-xl border border-stone-200 dark:border-white/8 bg-white dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green dark:focus:ring-pine";

const saveButtonClass =
  "px-4 py-2 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:opacity-90 transition-opacity disabled:opacity-50 min-h-[40px]";

/**
 * Envelope target editor (Gap-13-style post-setup edits): rename an envelope,
 * change its monthly funding, archive it, or add a new one. Funding changes
 * apply from NEXT month (the current month's ledger snapshot is frozen);
 * archiving keeps history and mappings ("Archived envelope") — the server
 * only ever soft-deletes.
 */
export default function EnvelopeTargetsEditor({
  initialEnvelopes,
}: {
  initialEnvelopes: { id: string; name: string; monthlyFundingCents: number }[];
}) {
  const [envelopes, setEnvelopes] = useState<EnvelopeDraft[]>(
    initialEnvelopes.map((e) => ({
      id:                e.id,
      name:              e.name,
      fundingInput:      centsToDollarInput(e.monthlyFundingCents),
      savedName:         e.name,
      savedFundingCents: e.monthlyFundingCents,
    })),
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newFundingInput, setNewFundingInput] = useState("");
  const [adding, setAdding] = useState(false);

  const fundedTotal = envelopes.reduce((sum, e) => {
    const cents = parseDollarsToCents(e.fundingInput);
    return sum + (cents ?? e.savedFundingCents);
  }, 0);

  async function saveRow(draft: EnvelopeDraft) {
    const name = draft.name.trim();
    const cents = parseDollarsToCents(draft.fundingInput);
    if (!name) { toast.error("Give the envelope a name"); return; }
    if (cents === null) { toast.error("Enter a valid dollar amount"); return; }
    setBusyId(draft.id);
    try {
      const res = await fetch(`/api/settings/budget/envelope/envelopes/${draft.id}`, {
        method:  "PATCH",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ name, monthlyFundingCents: cents }),
      });
      if (!res.ok) {
        toast.error("Couldn't save that envelope. Please try again.");
        return;
      }
      setEnvelopes((prev) =>
        prev.map((e) => (e.id === draft.id ? { ...e, savedName: name, savedFundingCents: cents } : e)),
      );
      toast.success(
        cents !== draft.savedFundingCents
          ? "Envelope updated — new funding starts next month"
          : "Envelope updated",
      );
      notifyTargetsSaved();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setBusyId(null);
    }
  }

  async function archiveRow(draft: EnvelopeDraft) {
    if (!window.confirm(
      `Archive "${draft.savedName}"? Its history and transaction assignments are kept — it just stops being funded and disappears from your active list.`,
    )) return;
    setBusyId(draft.id);
    try {
      const res = await fetch(`/api/settings/budget/envelope/envelopes/${draft.id}`, { method: "DELETE" });
      if (!res.ok) {
        toast.error("Couldn't archive that envelope. Please try again.");
        return;
      }
      setEnvelopes((prev) => prev.filter((e) => e.id !== draft.id));
      toast.success("Envelope archived");
      notifyTargetsSaved();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setBusyId(null);
    }
  }

  async function addEnvelope() {
    const name = newName.trim();
    const cents = parseDollarsToCents(newFundingInput);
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
      const body = (await res.json()) as { id: string };
      setEnvelopes((prev) => [
        ...prev,
        { id: body.id, name, fundingInput: centsToDollarInput(cents), savedName: name, savedFundingCents: cents },
      ]);
      setNewName("");
      setNewFundingInput("");
      toast.success("Envelope added");
      notifyTargetsSaved();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setAdding(false);
    }
  }

  return (
    <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
      <div className="mb-4">
        <p className="text-sm font-bold text-brand-black dark:text-ink-50">Envelopes</p>
        <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">
          {fmtCentsRound(fundedTotal)}/mo funded · funding changes start next month — this
          month&apos;s envelopes keep the amount they opened with. Archiving keeps history and
          transaction assignments.
        </p>
      </div>

      {envelopes.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-4">No active envelopes.</p>
      ) : (
        <ul className="space-y-3 mb-5">
          {envelopes.map((e) => {
            const dirty =
              e.name.trim() !== e.savedName ||
              parseDollarsToCents(e.fundingInput) !== e.savedFundingCents;
            return (
              <li key={e.id} className="flex flex-wrap items-center gap-2">
                <label htmlFor={`env-name-${e.id}`} className="sr-only">Envelope name</label>
                <input
                  id={`env-name-${e.id}`}
                  value={e.name}
                  onChange={(ev) =>
                    setEnvelopes((prev) => prev.map((x) => (x.id === e.id ? { ...x, name: ev.target.value } : x)))
                  }
                  className={`${inputClass} flex-1 min-w-[140px]`}
                />
                <label htmlFor={`env-funding-${e.id}`} className="sr-only">Monthly funding in dollars</label>
                <input
                  id={`env-funding-${e.id}`}
                  inputMode="decimal"
                  value={e.fundingInput}
                  onChange={(ev) =>
                    setEnvelopes((prev) => prev.map((x) => (x.id === e.id ? { ...x, fundingInput: ev.target.value } : x)))
                  }
                  className={`${inputClass} w-28`}
                  aria-label={`Monthly funding for ${e.savedName}`}
                />
                <button
                  type="button"
                  onClick={() => void saveRow(e)}
                  disabled={!dirty || busyId === e.id}
                  className={saveButtonClass}
                >
                  {busyId === e.id ? "Saving…" : "Save"}
                </button>
                <button
                  type="button"
                  onClick={() => void archiveRow(e)}
                  disabled={busyId === e.id}
                  className="px-3 py-2 rounded-xl text-sm font-semibold text-gray-500 dark:text-ink-50/65 hover:text-rose-600 disabled:opacity-50 min-h-[40px]"
                >
                  Archive
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="border-t border-stone-100 dark:border-white/5 pt-4">
        <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">
          Add an envelope
        </p>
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
            value={newFundingInput}
            onChange={(e) => setNewFundingInput(e.target.value)}
            className={`${inputClass} w-28`}
          />
          <button
            type="button"
            onClick={() => void addEnvelope()}
            disabled={adding || !newName.trim() || !newFundingInput.trim()}
            className={saveButtonClass}
          >
            {adding ? "Adding…" : "Add"}
          </button>
        </div>
      </div>
    </div>
  );
}
