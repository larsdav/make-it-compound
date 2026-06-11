"use client";

import { useState } from "react";
import Link from "next/link";

/**
 * DB-backed first-run setup checklist on /coach. Every item reflects real
 * completion state passed from the server, so it persists across
 * browsers/devices and auto-resolves as the coach actually does the work.
 * The server omits the card entirely once every step is done (see
 * CoachDashboardPage), so this component always renders at least one
 * outstanding step.
 *
 * Steps:
 *  1. Plan active        — always true by the time the dashboard renders
 *  2. Add photo + bio     — coach_profiles.avatar_r2_key + short_bio present
 *  3. Invite first client — at least one active coach_connections row
 */

interface Props {
  /** coach_profiles.avatar_r2_key is non-null. */
  hasPhoto: boolean;
  /** coach_profiles.short_bio is non-empty. */
  hasBio: boolean;
  /** At least one active client connection exists. */
  hasClients: boolean;
  /** The coach's MIC-XXXXXX code, shown so they can copy/share it. */
  connectionCode: string | null;
}

export default function CoachSetupChecklist({ hasPhoto, hasBio, hasClients, connectionCode }: Props) {
  const [copied, setCopied] = useState(false);

  const profileDone = hasPhoto && hasBio;

  async function copyCode() {
    if (!connectionCode) return;
    try {
      await navigator.clipboard.writeText(connectionCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* best-effort */ }
  }

  const items: Array<{ done: boolean; label: React.ReactNode; hint?: string }> = [
    {
      done: true,
      label: "Plan active",
    },
    {
      done: profileDone,
      label: (
        <Link href="/coach/settings" className="text-brand-gold underline hover:text-amber-300">
          Add a photo + short bio
        </Link>
      ),
      hint: hasPhoto
        ? "Add a short bio so clients see who you are."
        : hasBio
          ? "Add a headshot so clients see a face when you invite them."
          : "So clients see a face when you invite them.",
    },
    {
      done: hasClients,
      label: (
        <Link href="/coach/invite" className="text-brand-gold underline hover:text-amber-300">
          Invite your first client
        </Link>
      ),
      hint: "By email, or share your coach code below.",
    },
  ];

  return (
    <div
      role="region"
      aria-labelledby="coach-setup-heading"
      className="bg-brand-green dark:bg-pine-deep text-white rounded-2xl p-6 lg:p-8 mb-8 shadow-sm"
    >
      <p className="text-brand-gold text-xs font-bold uppercase tracking-widest mb-2">
        Welcome to Compound for Coaches
      </p>
      <h2 id="coach-setup-heading" className="text-2xl lg:text-3xl font-bold leading-tight mb-5">
        You&apos;re in. A couple steps to your first session.
      </h2>

      <ul className="space-y-3 text-sm mb-5">
        {items.map((item, i) => (
          <li key={i} className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className={`mt-0.5 flex-shrink-0 w-5 h-5 rounded-full border-2 flex items-center justify-center text-xs font-bold ${
                item.done
                  ? "bg-brand-gold border-brand-gold text-brand-green"
                  : "border-white/50 text-transparent"
              }`}
            >
              ✓
            </span>
            <span className={item.done ? "text-white/75 line-through" : "text-white/90"}>
              {item.label}
              {!item.done && item.hint && (
                <span className="block text-xs text-white/75 no-underline mt-0.5">{item.hint}</span>
              )}
            </span>
          </li>
        ))}
      </ul>

      {connectionCode && (
        <div className="bg-white/10 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="flex-1 min-w-0">
            <p className="text-xs text-white/80 uppercase tracking-wider mb-1">Your Coach Code</p>
            {/* xl + bold qualifies as WCAG large text (≥18.66px bold), where
                gold-on-green's 3.7:1 passes; at text-lg it would need 4.5:1. */}
            <code className="font-mono text-xl font-bold text-brand-gold">{connectionCode}</code>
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
