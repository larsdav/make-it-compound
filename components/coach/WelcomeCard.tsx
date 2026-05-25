"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";

/**
 * Dismissible first-run welcome on /coach. Shows once per browser via
 * localStorage so a coach who clears their browser still gets re-onboarded
 * if they're new again. Skipped entirely once the coach has at least one
 * connected client (server passes `hasClients`).
 */

const KEY   = "mic-coach-welcome-dismissed";
const EVENT = "mic:coach-welcome-dismissed-change";

function subscribe(cb: () => void): () => void {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}

function getDismissed(): boolean {
  return localStorage.getItem(KEY) === "1";
}

// SSR: report as dismissed so the card doesn't flash before hydration
// reveals the real preference.
function getServerDismissed(): boolean {
  return true;
}

interface Props {
  /** The coach's MIC-XXXXXX code, shown so they can copy/share it. */
  connectionCode: string | null;
  /** Hide entirely when the coach already has any active client. */
  hasClients: boolean;
}

export default function WelcomeCard({ connectionCode, hasClients }: Props) {
  const [copied, setCopied] = useState(false);
  const dismissed = useSyncExternalStore(subscribe, getDismissed, getServerDismissed);

  if (hasClients || dismissed) return null;

  function dismiss() {
    localStorage.setItem(KEY, "1");
    window.dispatchEvent(new Event(EVENT));
  }

  async function copyCode() {
    if (!connectionCode) return;
    try {
      await navigator.clipboard.writeText(connectionCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* best-effort */ }
  }

  return (
    <div
      role="region"
      aria-labelledby="coach-welcome-heading"
      className="bg-brand-green text-white rounded-2xl p-6 lg:p-8 mb-8 relative shadow-sm"
    >
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss welcome"
        className="absolute top-3 right-3 p-2 text-white/70 hover:text-white transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"
      >
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>

      <p className="text-brand-gold text-xs font-bold uppercase tracking-widest mb-2">
        Welcome to Compound for Coaches
      </p>
      <h2 id="coach-welcome-heading" className="text-2xl lg:text-3xl font-bold leading-tight mb-3 pr-10">
        You&apos;re in. Three steps to your first session.
      </h2>
      <ol className="space-y-2 text-sm text-white/90 mb-5 list-decimal list-inside marker:text-brand-gold marker:font-bold">
        <li>
          <Link href="/coach/settings" className="text-brand-gold underline hover:text-amber-300">
            Add a photo + short bio
          </Link>{" "}
          so clients see a face when you invite them.
        </li>
        <li>
          <Link href="/coach/invite" className="text-brand-gold underline hover:text-amber-300">
            Invite your first client
          </Link>{" "}
          by email, or share your coach code below.
        </li>
        <li>
          Walk into your next session already knowing where they stand.
        </li>
      </ol>

      {connectionCode && (
        <div className="bg-white/10 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="flex-1 min-w-0">
            <p className="text-xs text-white/70 uppercase tracking-wider mb-1">Your coach code</p>
            <code className="font-mono text-lg text-brand-gold">{connectionCode}</code>
          </div>
          <button
            type="button"
            onClick={copyCode}
            className="px-4 py-2 rounded-xl bg-white text-brand-green font-semibold text-xs hover:bg-white/90 transition-colors min-h-[44px]"
            aria-label="Copy coach code"
          >
            {copied ? "Copied!" : "Copy code"}
          </button>
        </div>
      )}
    </div>
  );
}
