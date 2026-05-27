"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { validateEmail, validateRequired } from "@/lib/form-validation";

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
  }
}

type Status = "idle" | "loading" | "success" | "error";

type FieldErrors = { first_name: string | null; email: string | null; consent: string | null };

export default function LeadMagnetForm() {
  const router = useRouter();
  const [agreed, setAgreed] = useState(false);
  const [status, setStatus] = useState<Status>("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({ first_name: null, email: null, consent: null });

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();

    const form = e.currentTarget;
    const email = (form.elements.namedItem("email") as HTMLInputElement).value;
    const firstName = (form.elements.namedItem("first_name") as HTMLInputElement).value;

    const errors: FieldErrors = {
      first_name: validateRequired(firstName, "First name"),
      email: validateEmail(email),
      consent: agreed ? null : "Please agree to the Privacy Policy and Terms to continue",
    };
    setFieldErrors(errors);
    if (errors.first_name || errors.email || errors.consent) return;

    setStatus("loading");
    setErrorMsg("");

    try {
      const res = await fetch("/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, firstName, audience: "consumer", signupSource: "lead_magnet" }),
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

  const disabled = status === "loading" || status === "success";

  return (
    <form className="space-y-3" onSubmit={handleSubmit} noValidate aria-label="Download free budget kit">
      <div>
        <label
          htmlFor="lm-first-name"
          className="block text-xs font-semibold text-brand-black uppercase tracking-wider mb-1.5"
        >
          First name <span className="text-rose-500" aria-hidden="true">*</span>
        </label>
        <input
          id="lm-first-name"
          name="first_name"
          type="text"
          placeholder="Sarah"
          autoComplete="given-name"
          maxLength={50}
          disabled={disabled}
          aria-required="true"
          aria-describedby={fieldErrors.first_name ? "lm-first-name-err" : undefined}
          aria-invalid={!!fieldErrors.first_name}
          onChange={() => setFieldErrors(f => ({ ...f, first_name: null }))}
          className={`w-full px-4 py-3 rounded-xl border text-brand-black placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:border-transparent disabled:opacity-60 ${
            fieldErrors.first_name
              ? "border-rose-400 focus:ring-rose-400"
              : "border-stone-200 focus:ring-brand-green"
          }`}
        />
        {fieldErrors.first_name && (
          <p id="lm-first-name-err" className="text-xs text-rose-600 mt-1" role="alert">
            {fieldErrors.first_name}
          </p>
        )}
      </div>
      <div>
        <label
          htmlFor="lm-email"
          className="block text-xs font-semibold text-brand-black uppercase tracking-wider mb-1.5"
        >
          Email address <span className="text-rose-500" aria-hidden="true">*</span>
        </label>
        <input
          id="lm-email"
          name="email"
          type="email"
          placeholder="sarah@example.com"
          autoComplete="email"
          disabled={disabled}
          aria-required="true"
          aria-describedby={fieldErrors.email ? "lm-email-err" : undefined}
          aria-invalid={!!fieldErrors.email}
          onChange={() => setFieldErrors(f => ({ ...f, email: null }))}
          className={`w-full px-4 py-3 rounded-xl border text-brand-black placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:border-transparent disabled:opacity-60 ${
            fieldErrors.email
              ? "border-rose-400 focus:ring-rose-400"
              : "border-stone-200 focus:ring-brand-green"
          }`}
        />
        {fieldErrors.email && (
          <p id="lm-email-err" className="text-xs text-rose-600 mt-1" role="alert">
            {fieldErrors.email}
          </p>
        )}
      </div>

      {/* Consent checkbox */}
      <div>
        <label className="flex items-start gap-3 cursor-pointer group" htmlFor="lm-consent">
          <div className="relative mt-0.5 shrink-0">
            <input
              id="lm-consent"
              type="checkbox"
              checked={agreed}
              onChange={(e) => { setAgreed(e.target.checked); setFieldErrors(f => ({ ...f, consent: null })); }}
              disabled={disabled}
              aria-describedby={fieldErrors.consent ? "lm-consent-err" : undefined}
              aria-invalid={!!fieldErrors.consent}
              className="sr-only"
            />
            <div
              className={`w-5 h-5 rounded border-2 flex items-center justify-center transition-colors ${
                fieldErrors.consent
                  ? "border-rose-400 bg-white"
                  : agreed
                    ? "bg-brand-green border-brand-green"
                    : "bg-white border-stone-300 group-hover:border-brand-green"
              }`}
            >
              {agreed && (
                <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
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
        {fieldErrors.consent && (
          <p id="lm-consent-err" className="text-xs text-rose-600 mt-1" role="alert">
            {fieldErrors.consent}
          </p>
        )}
      </div>

      {status === "error" && (
        <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-xl px-4 py-3" role="alert" aria-live="assertive">
          {errorMsg}
        </p>
      )}

      <button
        type="submit"
        disabled={disabled}
        aria-disabled={disabled}
        className={`w-full font-bold py-3.5 px-6 rounded-xl transition-colors text-sm disabled:cursor-not-allowed flex items-center justify-center gap-2 ${
          status === "success"
            ? "bg-brand-green text-white"
            : "bg-brand-gold text-brand-black hover:bg-amber-400 disabled:opacity-50"
        }`}
      >
        {status === "loading" && (
          <>
            <svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24" aria-hidden="true">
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
