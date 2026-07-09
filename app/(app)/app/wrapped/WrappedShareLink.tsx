"use client";

import { useState } from "react";
import Button from "@/components/ui/Button";
import { createWrappedShareAction, revokeWrappedShareAction } from "./actions";

/**
 * Public share-LINK controls for /app/wrapped (distinct from the PNG share
 * card above it). Sharing is an explicit opt-in: nothing is public until the
 * user creates the link. The public page renders a snapshot FROZEN at share
 * time and whitelisted to counts/percentages/booleans/method label — the
 * "shows / never shows" list below is part of the consent, keep it accurate
 * (source of truth: wrappedShareSnapshotSchema in
 * lib/mutations/wrapped-share.ts). Unshare revokes instantly (public page
 * 404s); re-sharing after that mints a fresh URL.
 */
export default function WrappedShareLink({
  year,
  initialShareUrl,
}: {
  year: number;
  initialShareUrl: string | null;
}) {
  const [shareUrl, setShareUrl] = useState<string | null>(initialShareUrl);
  const [busy, setBusy]         = useState(false);
  const [copied, setCopied]     = useState(false);
  const [error, setError]       = useState<string | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const res = await createWrappedShareAction(year);
      if (res.ok) setShareUrl(res.url);
      else setError(res.error);
    } catch {
      setError("Something went wrong creating your share link. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    setBusy(true);
    setError(null);
    try {
      const res = await revokeWrappedShareAction(year);
      if (res.ok) {
        setShareUrl(null);
        setCopied(false);
      } else {
        setError(res.error);
      }
    } catch {
      setError("Something went wrong turning off your share link. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable — the URL is visible and selectable below.
    }
  }

  return (
    <div className="space-y-4">
      <div className="text-xs text-gray-500 dark:text-ink-50/65 leading-relaxed space-y-1">
        <p className="font-semibold text-brand-black dark:text-ink-50">
          The public page shows only:
        </p>
        <p>
          Months on budget, transactions tracked, savings rate (%), goals
          completed, wins celebrated, whether you paid down debt and whether
          your net worth grew (direction only), your budgeting style, and a
          few playful titles.
        </p>
        <p className="font-semibold text-brand-black dark:text-ink-50 pt-1">
          It never shows:
        </p>
        <p>
          Dollar amounts, balances, account or bank names, merchants, category
          names, or your name. The page is a snapshot frozen when you share —
          your data afterwards stays private, and you can turn the link off
          any time.
        </p>
      </div>

      {shareUrl ? (
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              readOnly
              value={shareUrl}
              onFocus={(e) => e.currentTarget.select()}
              aria-label="Your public Wrapped link"
              className="flex-1 min-w-0 px-3 py-2.5 text-xs rounded-xl border border-stone-200 dark:border-white/8 bg-stone-50 dark:bg-ink-700 text-brand-black dark:text-ink-50"
            />
            <Button type="button" variant="neutral" size="sm" onClick={copy}>
              {copied ? "Copied!" : "Copy link"}
            </Button>
          </div>
          <Button type="button" variant="neutral" size="sm" onClick={revoke} loading={busy}>
            {busy ? "Turning off…" : "Unshare — turn this link off"}
          </Button>
        </div>
      ) : (
        <Button type="button" variant="primary" onClick={create} loading={busy}>
          {busy ? "Creating…" : "Create my public link"}
        </Button>
      )}

      {error && <p className="text-xs text-danger leading-relaxed">{error}</p>}
    </div>
  );
}
