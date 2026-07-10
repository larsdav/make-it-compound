"use client";

import { useState } from "react";
import Button from "@/components/ui/Button";

/**
 * The referral-link input (select-on-focus) + copy button. Client component
 * because the select-on-focus handler can't live in the server page — passing
 * an event handler from a Server Component throws at RSC serialization and
 * took the whole page down (Sentry 2026-07-10).
 */
export default function ReferralLinkRow({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked — the visible input stays selectable.
    }
  }

  return (
    <div className="flex flex-col sm:flex-row gap-3">
      <input
        readOnly
        value={url}
        onFocus={(e) => e.currentTarget.select()}
        className="w-full px-3.5 py-2.5 rounded-xl border border-stone-200 dark:border-white/10 bg-offwhite dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50 font-mono"
        aria-label="Your referral link"
      />
      <Button type="button" variant="primary" size="sm" onClick={copy}>
        {copied ? "Copied ✓" : "Copy link"}
      </Button>
    </div>
  );
}
