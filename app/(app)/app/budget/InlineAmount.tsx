"use client";

import { useEffect, useRef, useState } from "react";
import { fmtCents } from "@/lib/format";

interface Props {
  /** The persisted amount in cents (the server value). */
  valueCents: number;
  /** Accessible label, e.g. "Budget for Groceries". */
  ariaLabel: string;
  /** Persist the new amount. Return an error string to surface (the field
   *  reverts), or null/void on success. */
  onSave: (cents: number) => Promise<string | null | void>;
}

/**
 * Tap-to-edit currency amount. Renders the formatted value as a subtle button;
 * clicking turns it into a focused number input that commits on Enter/blur and
 * reverts on Escape. Optimistic: the new value shows immediately and is rolled
 * back if the save fails. Replaces the old global "Edit budget" mode â€” each row
 * is now editable in place.
 */
export default function InlineAmount({ valueCents, ariaLabel, onSave }: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  // Optimistic override tagged with the server value it was based on. Once the
  // prop (`valueCents`) changes â€” i.e. the router.refresh lands â€” `base` no
  // longer matches and the override is ignored without needing an effect to
  // clear it. (Avoids the set-state-in-effect anti-pattern.)
  const [optimistic, setOptimistic] = useState<{ base: number; value: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) { inputRef.current?.focus(); inputRef.current?.select(); }
  }, [editing]);

  const shown = optimistic && optimistic.base === valueCents ? optimistic.value : valueCents;

  function begin() {
    setDraft((shown / 100).toFixed(2));
    setEditing(true);
  }

  async function commit() {
    if (!editing) return;
    setEditing(false);
    const parsed = Math.round(parseFloat(draft || "0") * 100);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed === shown) return;
    setOptimistic({ base: valueCents, value: parsed });
    setSaving(true);
    let err: string | null | void;
    try {
      err = await onSave(parsed);
    } catch {
      // onSave threw (server action / fetch rejected) â€” clear the saving
      // state and revert the optimistic value so the row doesn't stay dimmed
      // showing an unsaved amount.
      setSaving(false);
      setOptimistic(null);
      return;
    }
    setSaving(false);
    if (err) setOptimistic(null); // revert â€” parent surfaces the toast
  }

  if (editing) {
    return (
      <div className="relative w-28">
        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-xs" aria-hidden="true">$</span>
        <input
          ref={inputRef}
          type="text" inputMode="decimal"
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={e => {
            if (e.key === "Enter") { e.preventDefault(); commit(); }
            else if (e.key === "Escape") { e.preventDefault(); setEditing(false); }
          }}
          aria-label={ariaLabel}
          className="w-full pl-5 pr-2 py-1 text-sm text-right border border-stone-200 dark:border-dark-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-brand-green dark:bg-dark-600 dark:text-paper"
        />
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={begin}
      aria-label={`${ariaLabel}: ${fmtCents(shown)}. Tap to edit.`}
      className={`text-sm text-gray-500 dark:text-paper/70 hover:text-brand-green dark:hover:text-mint rounded px-1 -mx-1 underline decoration-dotted decoration-gray-300 dark:decoration-paper/40 underline-offset-4 hover:decoration-brand-green transition-colors ${saving ? "opacity-50" : ""}`}
    >
      {fmtCents(shown)}
    </button>
  );
}
