"use client";

/**
 * "Share snapshot" affordance for a monthly report. Opens a branded, screenshot-
 * friendly card in a modal and offers a one-tap Share (Web Share API where
 * available) or Copy of the text caption. The visual card is the screenshot
 * target; the text caption comes from the pure buildShareSummary helper so the
 * wording is tested and consistent.
 *
 * No image-generation dependency: we share text + let the user screenshot the
 * card (the reliable cross-platform path). Privacy-light caption by default —
 * leads with the savings rate + win, not raw income.
 */

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { buildShareSummary, savingsRatePct } from "@/lib/reports/share-summary";

interface Props {
  label:            string;
  totalSavedCents:  number;
  totalIncomeCents: number;
  safeToSpendCents: number | null;
  biggestWinTitle:  string | null;
}

function usd(cents: number): string {
  return `$${Math.round(cents / 100).toLocaleString()}`;
}

export default function ShareReportButton(props: Props) {
  const [open, setOpen] = useState(false);

  const summary = buildShareSummary({
    label:            props.label,
    totalSavedCents:  props.totalSavedCents,
    totalIncomeCents: props.totalIncomeCents,
    safeToSpendCents: props.safeToSpendCents,
    biggestWinTitle:  props.biggestWinTitle,
  });
  const rate = savingsRatePct(props.totalSavedCents, props.totalIncomeCents);

  async function share() {
    // Prefer the native share sheet; fall back to clipboard.
    const nav = typeof navigator !== "undefined" ? navigator : undefined;
    if (nav && typeof nav.share === "function") {
      try {
        await nav.share({ text: summary });
        return;
      } catch {
        // user cancelled or share failed — fall through to copy
      }
    }
    try {
      await navigator.clipboard.writeText(summary);
      toast.success("Snapshot copied — paste it anywhere.");
    } catch {
      toast.error("Couldn't copy. Long-press the card to screenshot it instead.");
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-2 text-sm font-semibold text-brand-green hover:underline"
      >
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M8.684 13.342a3 3 0 100-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" />
        </svg>
        Share snapshot
      </button>

      {open && (
        <ShareModal onClose={() => setOpen(false)} onShare={share} summary={summary}>
          {/* The branded snapshot card — the screenshot target. */}
          <div className="rounded-2xl bg-gradient-to-br from-brand-green to-emerald-800 text-white p-6 shadow-lg">
            <p className="text-xs font-semibold uppercase tracking-widest opacity-80 mb-4">{props.label} · Money snapshot</p>
            {rate !== null ? (
              <>
                <p className="text-5xl font-black tabular-nums leading-none">{rate}%</p>
                <p className="text-sm opacity-90 mt-1">savings rate</p>
              </>
            ) : (
              <>
                <p className="text-4xl font-black tabular-nums leading-none">{usd(props.totalSavedCents)}</p>
                <p className="text-sm opacity-90 mt-1">saved this month</p>
              </>
            )}
            <div className="mt-5 grid grid-cols-2 gap-3 text-sm">
              <div className="rounded-xl bg-white/10 px-3 py-2">
                <p className="text-[10px] uppercase tracking-wider opacity-75">Saved</p>
                <p className="font-bold tabular-nums">{usd(props.totalSavedCents)}</p>
              </div>
              {props.safeToSpendCents !== null && (
                <div className="rounded-xl bg-white/10 px-3 py-2">
                  <p className="text-[10px] uppercase tracking-wider opacity-75">Safe to Spend</p>
                  <p className="font-bold tabular-nums">{usd(props.safeToSpendCents)}</p>
                </div>
              )}
            </div>
            {props.biggestWinTitle && (
              <p className="mt-4 text-sm font-semibold">🏆 {props.biggestWinTitle}</p>
            )}
            <p className="mt-5 text-[11px] opacity-70">Make It Compound</p>
          </div>
        </ShareModal>
      )}
    </>
  );
}

function ShareModal({
  children, summary, onShare, onClose,
}: {
  children: React.ReactNode;
  summary:  string;
  onShare:  () => void;
  onClose:  () => void;
}) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") onClose(); }
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Share your money snapshot"
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div onClick={(e) => e.stopPropagation()} className="relative w-full max-w-sm">
        {children}
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={onShare}
            className="flex-1 bg-white text-brand-green font-semibold py-2.5 rounded-xl shadow hover:bg-stone-50 transition-colors"
          >
            Share
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="px-4 py-2.5 bg-white/90 text-gray-600 font-semibold rounded-xl shadow hover:bg-white transition-colors"
          >
            Close
          </button>
        </div>
        <p className="sr-only">{summary}</p>
      </div>
    </div>
  );
}
