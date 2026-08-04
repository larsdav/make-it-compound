"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { dismissHint } from "@/app/(app)/actions";
import { isStaleDeploymentError, toastStaleDeployment } from "@/lib/errors/stale-deployment";

interface Props {
  /** Stable key from `HINT_KEYS` in lib/hints.ts. Determines dismiss persistence. */
  hintKey: string;
  /** One-sentence headline. Keep it concrete — "Safe to spend is negative this month". */
  title: string;
  /** Two- to three-sentence explanation of what the user is seeing and what to do. */
  children: React.ReactNode;
  /** Optional /help article link for the full explanation. */
  learnMoreHref?: string;
  /** Tone affects the accent color. "info" is the default. */
  tone?: "info" | "warning" | "celebrate";
}

/**
 * One-shot teachable-moment card. Render conditionally based on the
 * page's data + the user's dismissed-hints Set:
 *
 *   {safeToSpend < 0 && !dismissedHints.has(HINT_KEYS.safeToSpendNegative) && (
 *     <ProactiveHint hintKey={HINT_KEYS.safeToSpendNegative} ... />
 *   )}
 *
 * The component owns the optimistic dismiss (hides instantly) + the
 * server round-trip (persists for next page load + other devices). If
 * the server fails the row stays visible — failure is loud, not silent.
 */
export default function ProactiveHint({ hintKey, title, children, learnMoreHref, tone = "info" }: Props) {
  const [hidden, setHidden] = useState(false);
  const [pending, startTransition] = useTransition();

  if (hidden) return null;

  function handleDismiss() {
    setHidden(true);
    startTransition(async () => {
      try {
        await dismissHint(hintKey);
      } catch (err) {
        // Network/server failed — roll back so the hint reappears on the
        // next render. The user can try again.
        setHidden(false);
        // …except under deploy skew, where retrying can never work: the card
        // silently popping back looks like a dead button, so say why.
        if (isStaleDeploymentError(err)) toastStaleDeployment();
      }
    });
  }

  const toneStyles = {
    info: {
      container: "bg-sky-50 dark:bg-sky-950/30 border-sky-200 dark:border-sky-900/40",
      accent:    "text-sky-700 dark:text-sky-300",
      icon:      "💡",
    },
    warning: {
      container: "bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/40",
      accent:    "text-amber-700 dark:text-amber-300",
      icon:      "⚠️",
    },
    celebrate: {
      container: "bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/40",
      accent:    "text-emerald-700 dark:text-emerald-300",
      icon:      "🎉",
    },
  }[tone];

  return (
    <div
      role="region"
      aria-label={title}
      className={`rounded-2xl border px-5 py-4 ${toneStyles.container}`}
    >
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className="text-xl shrink-0 leading-none mt-0.5">{toneStyles.icon}</span>
        <div className="flex-1 min-w-0">
          <p className={`text-sm font-bold ${toneStyles.accent}`}>{title}</p>
          <div className="text-sm text-brand-black dark:text-ink-50 mt-1 leading-relaxed">
            {children}
          </div>
          <div className="flex items-center gap-4 mt-3">
            {learnMoreHref && (
              <Link
                href={learnMoreHref}
                className={`text-xs font-semibold underline ${toneStyles.accent} hover:opacity-80`}
              >
                Learn more →
              </Link>
            )}
            <button
              type="button"
              onClick={handleDismiss}
              disabled={pending}
              className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 transition-colors disabled:opacity-50"
            >
              Got It
            </button>
          </div>
        </div>
        <button
          type="button"
          onClick={handleDismiss}
          disabled={pending}
          aria-label="Dismiss hint"
          className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center text-gray-500 dark:text-ink-50/65 hover:text-gray-700 dark:hover:text-ink-50/80 transition-colors shrink-0 -mt-0.5 -mr-1"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
    </div>
  );
}
