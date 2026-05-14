"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
  }
}

type Status = "idle" | "loading" | "success" | "error";

export default function LeadMagnetForm() {
  const router = useRouter();
  const [agreed, setAgreed] = useState(false);
  const [status, setStatus] = useState<Status>("idle");
  const [errorMsg, setErrorMsg] = useState("");

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!agreed) return;

    const form = e.currentTarget;
    const email = (form.elements.namedItem("email") as HTMLInputElement).value;
    const firstName = (form.elements.namedItem("first_name") as HTMLInputElement).value;

    setStatus("loading");
    setErrorMsg("");

    try {
      const res = await fetch("/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, firstName }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setErrorMsg((data as { error?: string }).error ?? "Something went wrong, please try again.");
        setStatus("error");
        return;
      }

      window.gtag?.("event", "lead_magnet_download", {
        event_category: "engagement",
        event_label: "family_budget_kit",
      });

      setStatus("success");
      setTimeout(() => router.push("/thank-you?type=kit"), 700);
    } catch {
      setErrorMsg("Network error — please check your connection and try again.");
      setStatus("error");
    }
  }

  return (
    <form className="space-y-3" onSubmit={handleSubmit} noValidate>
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
          disabled={status === "loading" || status === "success"}
          className="w-full px-4 py-3 rounded-xl border border-stone-200 text-brand-black placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent disabled:opacity-60"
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
          disabled={status === "loading" || status === "success"}
          className="w-full px-4 py-3 rounded-xl border border-stone-200 text-brand-black placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent disabled:opacity-60"
        />
      </div>

      {/* Consent checkbox */}
      <label className="flex items-start gap-3 cursor-pointer group">
        <div className="relative mt-0.5 shrink-0">
          <input
            type="checkbox"
            checked={agreed}
            onChange={(e) => setAgreed(e.target.checked)}
            disabled={status === "loading" || status === "success"}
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

      {status === "error" && (
        <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
          {errorMsg}
        </p>
      )}

      <button
        type="submit"
        disabled={!agreed || status === "loading" || status === "success"}
        className={`w-full font-bold py-3.5 px-6 rounded-xl transition-colors text-sm disabled:cursor-not-allowed flex items-center justify-center gap-2 ${
          status === "success"
            ? "bg-brand-green text-white"
            : "bg-brand-gold text-brand-black hover:bg-amber-400 disabled:opacity-50"
        }`}
      >
        {status === "loading" && (
          <>
            <svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
            </svg>
            Sending…
          </>
        )}
        {status === "success" && (
          <>
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
            </svg>
            Check your inbox!
          </>
        )}
        {(status === "idle" || status === "error") && "Send Me the Kit →"}
      </button>
    </form>
  );
}
