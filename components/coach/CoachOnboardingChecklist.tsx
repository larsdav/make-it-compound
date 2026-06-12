"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { logClientError } from "@/lib/log-client";

/**
 * Post-approval onboarding checklist on /coach (Gap 10). DB-backed
 * (coach_onboarding_progress): every step reflects real completion state and
 * auto-resolves as the coach actually does the work — there are no manual
 * checkboxes. Dismissible at any point (some coaches don't need
 * hand-holding); once dismissed or completed-and-acknowledged it is never
 * shown again (the server stops rendering it — see CoachDashboardPage).
 *
 * The "custom template" step appears only for custom-method coaches.
 */

interface Props {
  stepMethodologySet: boolean;
  stepCustomTemplateCreated: boolean;
  stepFirstClientInvited: boolean;
  stepFirstSessionNote: boolean;
  /** Show the "Create your custom template" step. */
  customStepApplicable: boolean;
  /** Every applicable step is done — show the completion state. */
  allDone: boolean;
}

export default function CoachOnboardingChecklist(props: Props) {
  const router = useRouter();
  const [dismissing, setDismissing] = useState(false);
  const [hidden, setHidden] = useState(false);

  async function dismiss() {
    setDismissing(true);
    try {
      const res = await fetch("/api/coach/onboarding/dismiss", { method: "POST" });
      if (!res.ok) throw new Error(`dismiss failed: ${res.status}`);
      setHidden(true);
      router.refresh();
    } catch (e) {
      logClientError("coach.onboarding_dismiss_failed", e, { module: "coach.onboarding" });
      setDismissing(false);
    }
  }

  if (hidden) return null;

  const items: Array<{ done: boolean; label: React.ReactNode; hint?: string }> = [
    {
      done: props.stepMethodologySet,
      label: (
        <Link href="/coach/settings/methodology" className="text-brand-gold underline hover:text-amber-300">
          Confirm your methodology
        </Link>
      ),
      hint: "We pre-set it from your application — take a look and adjust.",
    },
    ...(props.customStepApplicable
      ? [{
          done: props.stepCustomTemplateCreated,
          label: (
            <Link href="/coach/settings/methodology/custom" className="text-brand-gold underline hover:text-amber-300">
              Create your custom template
            </Link>
          ),
          hint: "Build your framework's buckets so clients can be onboarded onto it.",
        }]
      : []),
    {
      done: props.stepFirstClientInvited,
      label: (
        <Link href="/coach/invite" className="text-brand-gold underline hover:text-amber-300">
          Invite your first client
        </Link>
      ),
      hint: "By email, or share your coach code.",
    },
    {
      done: props.stepFirstSessionNote,
      label: <span>Write your first session note</span>,
      hint: "Open any client from the table below and add a note.",
    },
  ];

  return (
    <div
      role="region"
      aria-labelledby="coach-onboarding-heading"
      className="bg-brand-green dark:bg-pine-deep text-white rounded-2xl p-6 lg:p-8 mb-8 shadow-sm"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-brand-gold text-xs font-bold uppercase tracking-widest mb-2">
            Welcome to Compound for Coaches
          </p>
          <h2 id="coach-onboarding-heading" className="text-2xl lg:text-3xl font-bold leading-tight mb-5">
            {props.allDone
              ? "You're all set! Your coaching practice is ready."
              : "A few steps to your first session."}
          </h2>
        </div>
        <button
          type="button"
          onClick={dismiss}
          disabled={dismissing}
          className="shrink-0 text-xs font-semibold text-white/70 hover:text-white underline min-h-[44px] disabled:opacity-60"
        >
          {dismissing ? "Dismissing…" : "Dismiss"}
        </button>
      </div>

      <ul className="space-y-3 text-sm">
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
    </div>
  );
}
