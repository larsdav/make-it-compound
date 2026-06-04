"use client";

/**
 * Pro-tier white-label branding editor.
 *
 *   • Visible to all coaches, but inputs disabled with an upsell when
 *     the caller isn't on the Pro plan.
 *   • Live preview swatch so coaches see what their brand color
 *     looks like before saving.
 *   • Logo, color, and name/tagline all render inside connected clients'
 *     in-app portal (sidebar header + accent color).
 */

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { updateBranding } from "@/app/(coach)/coach/settings/branding.actions";
import BrandLogoUpload from "@/components/coach/BrandLogoUpload";

interface Props {
  isPro:          boolean;
  initialColor:   string | null;
  initialTagline: string | null;
  initialLogoKey: string | null;
}

const DEFAULT_GREEN = "#085041";
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export default function BrandingCard({ isPro, initialColor, initialTagline, initialLogoKey }: Props) {
  const router = useRouter();
  const [color, setColor] = useState(initialColor ?? "");
  const [tagline, setTagline] = useState(initialTagline ?? "");
  const [pending, startTransition] = useTransition();

  const colorValid = !color || HEX_RE.test(color);
  const previewColor = colorValid && color ? color : DEFAULT_GREEN;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!isPro) return;
    if (!colorValid) { toast.error("Color must be #RRGGBB"); return; }
    startTransition(async () => {
      const res = await updateBranding({ brandColor: color, brandTagline: tagline });
      if (!res.ok) toast.error(res.error);
      else {
        toast.success("Branding saved");
        router.refresh();
      }
    });
  }

  return (
    <section className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm p-6">
      <header className="flex items-baseline justify-between mb-1">
        <h2 className="text-sm font-bold text-brand-black dark:text-white">White-label branding</h2>
        <span className={`text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full ${
          isPro ? "bg-emerald-100 text-emerald-700" : "bg-stone-100 text-slate-500"
        }`}>
          {isPro ? "Pro" : "Pro plan only"}
        </span>
      </header>
      <p
        className="text-xs text-slate-500 mb-4 leading-relaxed"
        title="Renders in your connected clients' in-app portal: your logo in the sidebar header, your name/tagline beneath it, and your color on accents and buttons."
      >
        Your logo, name, and color render inside the Compound app for your connected clients —
        the sidebar header shows your logo, and your color accents buttons and highlights throughout.
      </p>

      {!isPro && (
        <div className="bg-stone-50 dark:bg-gray-800 border border-stone-200 dark:border-gray-700 rounded-xl p-4 mb-4">
          <p className="text-sm text-slate-600 dark:text-slate-300 mb-2">
            Upgrade to <strong className="text-brand-green">Pro ($199/mo)</strong> to enable white-label.
          </p>
          <Link href="/coach/settings?tab=billing" className="text-xs font-semibold text-brand-green underline">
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
          <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Brand color (hex)</span>
          <div className="mt-1 flex items-center gap-2">
            <input
              type="color"
              value={previewColor}
              onChange={(e) => setColor(e.target.value)}
              disabled={!isPro}
              className="h-10 w-12 rounded-lg cursor-pointer border border-stone-200 dark:border-gray-700"
              aria-label="Brand color picker"
            />
            <input
              type="text"
              value={color}
              onChange={(e) => setColor(e.target.value)}
              placeholder="#085041"
              disabled={!isPro}
              maxLength={7}
              aria-invalid={!colorValid}
              className="flex-1 rounded-lg border border-stone-200 dark:border-gray-700 px-3 py-2 text-sm font-mono bg-white dark:bg-gray-950 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
            />
          </div>
          {!colorValid && (
            <p className="text-xs text-rose-600 mt-1">Must be #RRGGBB (e.g. #085041)</p>
          )}
        </label>

        <label className="block">
          <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Tagline (≤80 chars)</span>
          <input
            type="text"
            value={tagline}
            onChange={(e) => setTagline(e.target.value)}
            maxLength={80}
            disabled={!isPro}
            placeholder="Compound, coached by Pat Jones"
            className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-gray-700 px-3 py-2 text-sm bg-white dark:bg-gray-950 text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
          />
        </label>

        {isPro && (
          <div className="text-right">
            <button
              type="submit"
              disabled={pending || !colorValid}
              className="min-h-[36px] px-4 py-2 rounded-lg bg-brand-green text-white text-sm font-semibold hover:bg-brand-green/85 disabled:opacity-50"
            >
              {pending ? "Saving…" : "Save branding"}
            </button>
          </div>
        )}
      </form>
    </section>
  );
}
