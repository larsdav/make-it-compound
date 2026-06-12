"use client";

/**
 * Pro-tier white-label branding editor.
 *
 *   • Visible to all coaches, but inputs disabled with an upsell when
 *     the caller isn't on the Pro plan.
 *   • Logo + name/tagline render inside connected clients' in-app portal
 *     (sidebar header). The brand-color repaint was removed in migration 0081 —
 *     it turned a client's whole portal off-brand.
 */

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { updateBranding } from "@/app/(coach)/coach/settings/branding.actions";
import BrandLogoUpload from "@/components/coach/BrandLogoUpload";
import { COACH_PLAN_BY_KEY } from "@/lib/coach/plans";

interface Props {
  isPro:          boolean;
  initialTagline: string | null;
  initialLogoKey: string | null;
}

export default function BrandingCard({ isPro, initialTagline, initialLogoKey }: Props) {
  const router = useRouter();
  const [tagline, setTagline] = useState(initialTagline ?? "");
  const [pending, startTransition] = useTransition();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!isPro) return;
    startTransition(async () => {
      const res = await updateBranding({ brandTagline: tagline });
      if (!res.ok) toast.error(res.error);
      else {
        toast.success("Branding saved");
        router.refresh();
      }
    });
  }

  return (
    <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
      <header className="flex items-baseline justify-between mb-1">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">White-label branding</h2>
        <span className={`text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full ${
          isPro ? "bg-emerald-100 text-emerald-700" : "bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80"
        }`}>
          {isPro ? "Pro" : "Pro plan only"}
        </span>
      </header>
      <p
        className="text-xs text-gray-500 dark:text-ink-50/65 mb-4 leading-relaxed"
        title="Renders in your connected clients' in-app portal: your logo in the sidebar header, with your name/tagline beneath it."
      >
        Your logo, name, and tagline render inside the Compound app for your connected clients —
        the sidebar header shows your logo with your tagline beneath it.
      </p>

      {!isPro && (
        <div className="bg-stone-50 dark:bg-ink-750 border border-stone-200 dark:border-white/5 rounded-xl p-4 mb-4">
          <p className="text-sm text-gray-600 dark:text-ink-50/80 mb-2">
            Upgrade to <strong className="text-brand-green dark:text-emerald-400">Pro (${COACH_PLAN_BY_KEY.pro.priceUsd}/mo)</strong> to enable white-label.
          </p>
          <Link href="/coach/settings?tab=billing" className="text-xs font-semibold text-brand-green dark:text-emerald-400 underline">
            View plans →
          </Link>
        </div>
      )}

      {/* Logo upload posts to its own Pro-gated route — kept outside the
          color/tagline <form> so it isn't disabled by the form's pointer-events
          wrapper (it manages its own isPro disable + upsell). */}
      <div className={`mb-4 ${!isPro ? "opacity-60 pointer-events-none" : ""}`}>
        <BrandLogoUpload isPro={isPro} currentKey={initialLogoKey} />
      </div>

      <form onSubmit={submit} className={`space-y-4 ${!isPro ? "opacity-60 pointer-events-none" : ""}`}>
        <label className="block">
          <span className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">Tagline (≤80 chars)</span>
          <input
            type="text"
            value={tagline}
            onChange={(e) => setTagline(e.target.value)}
            maxLength={80}
            disabled={!isPro}
            placeholder="Compound, coached by Pat Jones"
            className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-white/5 px-3 py-2 text-sm bg-white dark:bg-ink-900 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
          />
        </label>

        {isPro && (
          <div className="text-right">
            <button
              type="submit"
              disabled={pending}
              className="min-h-[36px] px-4 py-2 rounded-lg bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:bg-brand-green/85 disabled:opacity-50"
            >
              {pending ? "Saving…" : "Save branding"}
            </button>
          </div>
        )}
      </form>
    </section>
  );
}
