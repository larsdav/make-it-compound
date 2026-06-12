"use client";

import { useState } from "react";
import { toast } from "sonner";
import { fmtCentsRound } from "@/lib/format";
import type { FiftyThirtyTwentyBucketWire } from "@/schemas/api/responses";
import { notifyTargetsSaved } from "./targets-refresh";

const BUCKETS: { key: FiftyThirtyTwentyBucketWire; label: string }[] = [
  { key: "needs",   label: "Needs" },
  { key: "wants",   label: "Wants" },
  { key: "savings", label: "Savings" },
];

interface CategoryDraft {
  id: string;
  bucket: FiftyThirtyTwentyBucketWire;
  name: string;
}

const saveButtonClass =
  "px-4 py-2 rounded-xl text-sm font-semibold bg-brand-green dark:bg-pine-deep text-white hover:opacity-90 transition-opacity disabled:opacity-50 min-h-[40px]";

function Section({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="w-full flex items-center justify-between text-left px-6 py-4 min-h-[44px]"
      >
        <div>
          <p className="text-sm font-bold text-brand-black dark:text-ink-50">{title}</p>
          {subtitle && <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">{subtitle}</p>}
        </div>
        <span aria-hidden className="text-gray-400 text-sm">{open ? "▴" : "▾"}</span>
      </button>
      {open && <div className="px-6 pb-6">{children}</div>}
    </div>
  );
}

/**
 * 50/30/20 target editor (Gap 13): the percentage split (must sum to exactly
 * 100 — the save button stays disabled until it does) and the bucket category
 * assignments. Category/bucket changes apply to NEW transactions only; past
 * mappings keep the bucket they were assigned under.
 */
export default function FiftyThirtyTwentyTargetsEditor({
  monthlyIncomeCents,
  initialPercentages,
  initialCategories,
}: {
  monthlyIncomeCents: number | null;
  initialPercentages: { needs: number; wants: number; savings: number };
  initialCategories: { id: string; bucket: FiftyThirtyTwentyBucketWire; name: string; sortOrder: number }[];
}) {
  // ── Percentages ────────────────────────────────────────────────────────────
  const [pcts, setPcts] = useState(initialPercentages);
  const [savingPcts, setSavingPcts] = useState(false);
  const sum = pcts.needs + pcts.wants + pcts.savings;

  async function savePercentages() {
    if (sum !== 100) return;
    setSavingPcts(true);
    try {
      const res = await fetch("/api/settings/budget/fifty-thirty-twenty/percentages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ needsPct: pcts.needs, wantsPct: pcts.wants, savingsPct: pcts.savings }),
      });
      if (!res.ok) {
        toast.error("Couldn't save your split. Please try again.");
        return;
      }
      toast.success("Percentage split updated");
      notifyTargetsSaved();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setSavingPcts(false);
    }
  }

  // ── Categories ─────────────────────────────────────────────────────────────
  const [categories, setCategories] = useState<CategoryDraft[]>(
    [...initialCategories]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((c) => ({ id: c.id, bucket: c.bucket, name: c.name })),
  );
  const [newName, setNewName] = useState("");
  const [newBucket, setNewBucket] = useState<FiftyThirtyTwentyBucketWire>("needs");
  const [savingCategories, setSavingCategories] = useState(false);

  async function saveCategories() {
    setSavingCategories(true);
    try {
      const res = await fetch("/api/settings/budget/fifty-thirty-twenty/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          categories: categories.map((c, i) => ({ bucket: c.bucket, name: c.name, sortOrder: i })),
        }),
      });
      if (!res.ok) {
        toast.error("Couldn't save your categories. Please try again.");
        return;
      }
      toast.success("Categories updated");
      notifyTargetsSaved();
    } catch {
      toast.error("Couldn't reach the server. Please try again.");
    } finally {
      setSavingCategories(false);
    }
  }

  return (
    <>
      <Section
        title="Percentage split"
        subtitle={`${pcts.needs}/${pcts.wants}/${pcts.savings} — needs / wants / savings`}
      >
        {monthlyIncomeCents === null && (
          <p className="text-sm text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 rounded-xl px-4 py-3 mb-4 leading-relaxed">
            Add your monthly income above to see dollar amounts for each bucket.
          </p>
        )}
        <div className="space-y-4">
          {BUCKETS.map(({ key, label }) => (
            <div key={key}>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor={`pct-${key}`} className="text-sm font-semibold text-brand-black dark:text-ink-50">
                  {label}
                </label>
                <p className="text-sm text-gray-500 dark:text-ink-50/65">
                  {pcts[key]}%
                  {monthlyIncomeCents !== null && (
                    <span className="ml-2 font-semibold text-brand-black dark:text-ink-50">
                      {fmtCentsRound(Math.round((monthlyIncomeCents * pcts[key]) / 100))}
                    </span>
                  )}
                </p>
              </div>
              <input
                id={`pct-${key}`}
                type="range"
                min={0}
                max={100}
                step={1}
                value={pcts[key]}
                onChange={(e) => setPcts((p) => ({ ...p, [key]: Number(e.target.value) }))}
                className="w-full accent-brand-green dark:accent-mint"
              />
            </div>
          ))}
        </div>
        <div className="mt-4 pt-4 border-t border-stone-100 dark:border-white/8 flex items-center justify-between">
          <p className={`text-sm font-semibold ${sum === 100 ? "text-brand-green dark:text-mint" : "text-red-600 dark:text-red-400"}`}>
            Total: {sum}%{sum !== 100 && " — must add up to 100%"}
          </p>
          <button
            type="button"
            onClick={() => void savePercentages()}
            disabled={sum !== 100 || savingPcts}
            className={saveButtonClass}
          >
            {savingPcts ? "Saving…" : "Save split"}
          </button>
        </div>
      </Section>

      <Section title="Category assignments" subtitle={`${categories.length} categories across the three buckets`}>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-4 leading-relaxed">
          Category changes apply to new transactions. Past transactions keep their current
          assignments.
        </p>
        <div className="space-y-4">
          {BUCKETS.map(({ key, label }) => (
            <div key={key}>
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">{label}</p>
              <ul className="space-y-2">
                {categories.filter((c) => c.bucket === key).map((c) => (
                  <li key={c.id} className="flex items-center gap-2">
                    <p className="flex-1 text-sm text-brand-black dark:text-ink-50">{c.name}</p>
                    <select
                      value={c.bucket}
                      onChange={(e) =>
                        setCategories((rows) =>
                          rows.map((r) =>
                            r.id === c.id ? { ...r, bucket: e.target.value as FiftyThirtyTwentyBucketWire } : r,
                          ),
                        )
                      }
                      aria-label={`Bucket for ${c.name}`}
                      className="px-2 py-1.5 rounded-xl border border-stone-200 dark:border-white/8 bg-white dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50"
                    >
                      {BUCKETS.map((b) => (
                        <option key={b.key} value={b.key}>{b.label}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => setCategories((rows) => rows.filter((r) => r.id !== c.id))}
                      aria-label={`Remove ${c.name}`}
                      className="w-10 h-10 rounded-xl text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="New category name"
            aria-label="New category name"
            className="flex-1 min-w-[10rem] px-3 py-2 rounded-xl border border-stone-200 dark:border-white/8 bg-white dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green dark:focus:ring-pine"
          />
          <select
            value={newBucket}
            onChange={(e) => setNewBucket(e.target.value as FiftyThirtyTwentyBucketWire)}
            aria-label="Bucket for the new category"
            className="px-2 py-2 rounded-xl border border-stone-200 dark:border-white/8 bg-white dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50"
          >
            {BUCKETS.map((b) => (
              <option key={b.key} value={b.key}>{b.label}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => {
              const name = newName.trim();
              if (!name) return;
              setCategories((rows) => [...rows, { id: crypto.randomUUID(), bucket: newBucket, name }]);
              setNewName("");
            }}
            className="px-3 py-2 rounded-xl text-sm font-semibold text-brand-green dark:text-mint hover:bg-brand-green/10 dark:hover:bg-pine/15 transition-colors min-h-[40px]"
          >
            + Add
          </button>
        </div>
        <div className="mt-4 pt-4 border-t border-stone-100 dark:border-white/8 flex justify-end">
          <button type="button" onClick={() => void saveCategories()} disabled={savingCategories} className={saveButtonClass}>
            {savingCategories ? "Saving…" : "Save categories"}
          </button>
        </div>
      </Section>
    </>
  );
}
