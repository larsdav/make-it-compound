"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { markBillNotRecurring, undoMarkNotRecurring, setBillFrequency } from "./actions";
import { usePortalMenu } from "@/lib/hooks/usePortalMenu";
import type { FrequencyValue } from "@/lib/recurring-overrides";
import { toastActionError } from "@/lib/errors/stale-deployment";

interface Props {
  merchantKey: string;
  frequencyMonths: number;
  frequencyDays: number | null;
}

const FREQUENCY_OPTIONS: { label: string; value: FrequencyValue }[] = [
  { label: "Weekly",     value: { days: 7   } },
  { label: "Biweekly",  value: { days: 14  } },
  { label: "Monthly",   value: { months: 1 } },
  { label: "Quarterly", value: { months: 3 } },
  { label: "Annually",  value: { months: 12 } },
];

function currentFreqLabel(months: number, days: number | null): string {
  if (days === 7)  return "Weekly";
  if (days === 14) return "Biweekly";
  if (months === 3)  return "Quarterly";
  if (months === 12) return "Annually";
  return "Monthly";
}

export default function BillFeedbackButton({ merchantKey, frequencyMonths, frequencyDays }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [excluded, setExcluded] = useState(false);
  // Portal + viewport-flip positioning, shared with BudgetRowMenu via
  // usePortalMenu: the bill rows sit inside cards whose rounded corners come
  // with `overflow-hidden`, which clipped the old plain `absolute` dropdown on
  // the lower rows. Portaling to <body> escapes the clip; the menu flips
  // upward when there isn't room below so it's never cut off at the viewport
  // edge.
  const { open, toggle, close, coords, btnRef, menuRef } = usePortalMenu();

  async function handleExclude() {
    setBusy(true);
    close();
    let result: { error?: string };
    try {
      result = await markBillNotRecurring(merchantKey);
    } catch (err) {
      setBusy(false);
      toastActionError(err, "Couldn't reach the server. Please try again.");
      return;
    }
    setBusy(false);
    if (result.error) { toast.error(result.error); return; }
    setExcluded(true);
    toast.success("Removed from recurring bills", {
      action: {
        label: "Undo",
        onClick: async () => {
          try {
            const r = await undoMarkNotRecurring(merchantKey);
            if (r.error) { toast.error(r.error); return; }
            setExcluded(false);
            router.refresh();
          } catch (err) {
            toastActionError(err, "Couldn't undo — please try again.");
          }
        },
      },
    });
    router.refresh();
  }

  async function handleFrequency(freq: FrequencyValue) {
    setBusy(true);
    close();
    let result: { error?: string };
    try {
      result = await setBillFrequency(merchantKey, freq);
    } catch (err) {
      setBusy(false);
      toastActionError(err, "Couldn't reach the server. Please try again.");
      return;
    }
    setBusy(false);
    if (result.error) { toast.error(result.error); return; }
    toast.success("Billing frequency updated");
    router.refresh();
  }

  if (excluded) return null;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={toggle}
        disabled={busy}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label="Bill options"
        className="w-7 h-7 shrink-0 flex items-center justify-center rounded-lg text-gray-500 dark:text-ink-50/65 hover:bg-stone-100 dark:hover:bg-ink-750 hover:text-gray-600 dark:hover:text-ink-50/80 transition-colors disabled:opacity-40"
      >
        <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M10 3a1.5 1.5 0 110 3 1.5 1.5 0 010-3zm0 5.5a1.5 1.5 0 110 3 1.5 1.5 0 010-3zm0 5.5a1.5 1.5 0 110 3 1.5 1.5 0 010-3z" />
        </svg>
      </button>

      {open && createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label="Bill options"
          style={{
            position: "fixed",
            top: coords?.top ?? -9999,
            left: coords?.left ?? -9999,
            visibility: coords ? "visible" : "hidden",
          }}
          className="w-52 bg-white dark:bg-ink-750 border border-stone-200 dark:border-white/5 rounded-xl shadow-lg z-50 py-1 text-sm"
        >
          <p className="px-3 py-1.5 text-[10px] font-bold text-gray-500 dark:text-ink-50/65 uppercase tracking-widest">Billing Frequency</p>
          {FREQUENCY_OPTIONS.map(opt => {
            const isCurrent = opt.label === currentFreqLabel(frequencyMonths, frequencyDays);
            return (
              <button
                key={opt.label}
                role="menuitem"
                type="button"
                onClick={() => handleFrequency(opt.value)}
                className={`w-full text-left px-3 py-2 hover:bg-stone-50 dark:hover:bg-ink-700 transition-colors flex items-center justify-between ${
                  isCurrent ? "font-semibold text-brand-green" : "text-brand-black dark:text-ink-50"
                }`}
              >
                {opt.label}
                {isCurrent && <span className="text-brand-green text-xs">✓</span>}
              </button>
            );
          })}
          <div className="border-t border-stone-100 dark:border-white/5 mt-1 pt-1">
            <button
              role="menuitem"
              type="button"
              onClick={handleExclude}
              className="w-full text-left px-3 py-2 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/20 transition-colors"
            >
              Not a Recurring Bill
            </button>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
