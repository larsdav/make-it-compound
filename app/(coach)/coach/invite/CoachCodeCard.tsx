"use client";

import { useState } from "react";

/**
 * Prominent coach code display on /coach/invite.
 * Clients can enter this code in their settings to connect — no invite email needed.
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
    <div className="bg-brand-green dark:bg-pine-deep text-white rounded-2xl p-6 mb-8 flex flex-col sm:flex-row sm:items-center gap-4">
      <div className="flex-1 min-w-0">
        <p className="text-xs font-bold uppercase tracking-widest text-white/70 mb-1">Your coach code</p>
        <p className="font-mono text-3xl font-bold text-brand-gold tracking-wider">{code}</p>
        <p className="text-xs text-white/70 mt-1.5 leading-relaxed">
          Share this directly — clients enter it in <strong className="text-white">Settings → Coach</strong> to connect instantly without an invitation email.
        </p>
      </div>
      <button
        type="button"
        onClick={copy}
        className="shrink-0 px-5 py-3 rounded-xl bg-white text-brand-green font-semibold text-sm hover:bg-white/90 transition-colors min-h-[44px]"
      >
        {copied ? "Copied!" : "Copy code"}
      </button>
    </div>
  );
}
