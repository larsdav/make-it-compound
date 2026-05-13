"use client";

import { useState } from "react";
import Link from "next/link";

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
  }
}

export default function LeadMagnetForm() {
  const [agreed, setAgreed] = useState(false);

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    if (!agreed) {
      e.preventDefault();
      return;
    }
    window.gtag?.("event", "lead_magnet_download", {
      event_category: "engagement",
      event_label: "family_budget_kit",
    });
  }

  return (
    <form className="space-y-3" onSubmit={handleSubmit}>
      <div>
        <label
          htmlFor="first-name"
          className="block text-xs font-semibold text-brand-black uppercase tracking-wider mb-1.5"
        >
          First name
        </label>
        <input
          id="first-name"
          name="first_name"
          type="text"
          placeholder="Sarah"
          autoComplete="given-name"
          className="w-full px-4 py-3 rounded-xl border border-stone-200 text-brand-black placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent"
        />
      </div>
      <div>
        <label
          htmlFor="email"
          className="block text-xs font-semibold text-brand-black uppercase tracking-wider mb-1.5"
        >
          Email address
        </label>
        <input
          id="email"
          name="email"
          type="email"
          placeholder="sarah@example.com"
          autoComplete="email"
          required
          className="w-full px-4 py-3 rounded-xl border border-stone-200 text-brand-black placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent"
        />
      </div>

      {/* Consent checkbox */}
      <label className="flex items-start gap-3 cursor-pointer group">
        <div className="relative mt-0.5 shrink-0">
          <input
            type="checkbox"
            checked={agreed}
            onChange={(e) => setAgreed(e.target.checked)}
            className="sr-only"
          />
          <div
            className={`w-5 h-5 rounded border-2 flex items-center justify-center transition-colors ${
              agreed
                ? "bg-brand-green border-brand-green"
                : "bg-white border-stone-300 group-hover:border-brand-green"
            }`}
          >
            {agreed && (
              <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
              </svg>
            )}
          </div>
        </div>
        <span className="text-xs text-slate-600 leading-relaxed">
          I agree to the{" "}
          <Link
            href="/privacy"
            className="text-brand-green underline underline-offset-2 hover:text-brand-gold transition-colors"
            target="_blank"
          >
            Privacy Policy
          </Link>{" "}
          and{" "}
          <Link
            href="/terms"
            className="text-brand-green underline underline-offset-2 hover:text-brand-gold transition-colors"
            target="_blank"
          >
            Terms &amp; Conditions
          </Link>
        </span>
      </label>

      <button
        type="submit"
        disabled={!agreed}
        className="w-full bg-brand-gold text-brand-black font-bold py-3.5 px-6 rounded-xl hover:bg-amber-400 transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed"
      >
        Send Me the Kit →
      </button>
    </form>
  );
}
