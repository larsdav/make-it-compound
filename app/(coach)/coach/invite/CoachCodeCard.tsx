"use client";

import { useState } from "react";

/**
 * Slim coach-code strip at the top of /coach/invite. Clients can enter this
 * code in their settings to connect — no invite email needed. Deliberately
 * lightweight (a single-line tinted strip, not a full Card) so it doesn't
 * compete visually with the two invite-mechanism sections below it.
 */
export default function CoachCodeCard({ code }: { code: string | null }) {
  const [copied, setCopied] = useState(false);

  if (!code) return null;

  async function copy() {
    try {
      await navigator.clipboard.writeText(code!);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* best-effort */ }
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-stone-200/70 dark:border-white/8 bg-stone-50 dark:bg-ink-750 px-4 py-3 mb-6 text-sm">
      <span className="text-gray-500 dark:text-ink-50/65">Your code:</span>
      <code className="font-mono font-bold text-brand-green dark:text-emerald-400 tracking-wide">{code}</code>
      <span className="text-xs text-gray-500 dark:text-ink-50/65 hidden sm:inline">
        Clients enter it in Settings → Coach to connect instantly, no email needed.
      </span>
      <button
        type="button"
        onClick={copy}
        className="ml-auto shrink-0 px-3 py-1.5 rounded-lg border border-stone-200/70 dark:border-white/8 text-xs font-semibold text-brand-green dark:text-emerald-400 hover:bg-stone-100 dark:hover:bg-ink-700 transition-colors min-h-[36px]"
      >
        {copied ? "Copied!" : "Copy code"}
      </button>
    </div>
  );
}
