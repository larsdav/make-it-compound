"use client";

import { useState, useRef, useEffect } from "react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { markBillNotRecurring, undoMarkNotRecurring, setBillFrequency } from "./actions";
import type { FrequencyValue } from "@/lib/recurring-overrides";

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
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [excluded, setExcluded] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, [open]);

  async function handleExclude() {
    setBusy(true);
    setOpen(false);
    let result: { error?: string };
    try {
      result = await markBillNotRecurring(merchantKey);
    } catch {
      setBusy(false);
      toast.error("Couldn't reach the server. Please try again.");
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
          } catch {
            toast.error("Couldn't undo — please try again.");
          }
        },
      },
    });
    router.refresh();
  }

  async function handleFrequency(freq: FrequencyValue) {
    setBusy(true);
    setOpen(false);
    let result: { error?: string };
    try {
      result = await setBillFrequency(merchantKey, freq);
    } catch {
      setBusy(false);
      toast.error("Couldn't reach the server. Please try again.");
      return;
    }
    setBusy(false);
    if (result.error) { toast.error(result.error); return; }
    toast.success("Billing frequency updated");
    router.refresh();
  }

  if (excluded) return null;

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        disabled={busy}
        aria-label="Bill options"
        className="w-7 h-7 flex items-center justify-center rounded-lg text-gray-500 dark:text-gray-400 hover:bg-stone-100 dark:hover:bg-gray-800 hover:text-gray-600 dark:hover:text-gray-300 transition-colors disabled:opacity-40"
      >
        <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M10 3a1.5 1.5 0 110 3 1.5 1.5 0 010-3zm0 5.5a1.5 1.5 0 110 3 1.5 1.5 0 010-3zm0 5.5a1.5 1.5 0 110 3 1.5 1.5 0 010-3z" />
        </svg>
      </button>

      {open && (
        <div className="absolute right-0 top-8 z-50 w-52 bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-700 rounded-xl shadow-lg py-1 text-sm">
          <p className="px-3 py-1.5 text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-widest">Billing frequency</p>
          {FREQUENCY_OPTIONS.map(opt => {
            const isCurrent = opt.label === currentFreqLabel(frequencyMonths, frequencyDays);
            return (
              <button
                key={opt.label}
                type="button"
                onClick={() => handleFrequency(opt.value)}
                className={`w-full text-left px-3 py-2 hover:bg-stone-50 dark:hover:bg-gray-700 transition-colors flex items-center justify-between ${
                  isCurrent ? "font-semibold text-brand-green" : "text-brand-black dark:text-white"
                }`}
              >
                {opt.label}
                {isCurrent && <span className="text-brand-green text-xs">✓</span>}
              </button>
            );
          })}
          <div className="border-t border-stone-100 dark:border-gray-700 mt-1 pt-1">
            <button
              type="button"
              onClick={handleExclude}
              className="w-full text-left px-3 py-2 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/20 transition-colors"
            >
              Not a recurring bill
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
