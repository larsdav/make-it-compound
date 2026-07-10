"use client";

import { useState } from "react";

/**
 * Minimal inline copy-to-clipboard affordance for the coach connection code.
 * Used where a full CoachCodeCard/strip would be too heavy (e.g. the /coach
 * dashboard header) — the code's explanation lives on /coach/invite.
 */
export default function CopyCodeButton({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* best-effort */ }
  }

  return (
    <button
      type="button"
      onClick={copy}
      className="ml-1.5 px-2 py-0.5 rounded text-xs font-semibold text-brand-green dark:text-emerald-400 underline hover:no-underline min-h-[24px]"
    >
      {copied ? "Copied!" : "Copy"}
    </button>
  );
}
