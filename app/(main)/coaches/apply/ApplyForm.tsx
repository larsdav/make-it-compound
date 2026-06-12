"use client";

import { useState } from "react";
import Link from "next/link";
import { Turnstile } from "@marsidev/react-turnstile";
import { submitCoachApplyForm, type CoachApplyResult } from "./actions";
import { logClientError } from "@/lib/log-client";

type Status = "idle" | "submitting" | "submitted" | "error";

function Field(props: {
  label: string;
  name:  string;
  type:  string;
  required?: boolean;
  maxLength?: number;
  placeholder?: string;
  autoComplete?: string;
  inputMode?:    React.HTMLAttributes<HTMLInputElement>["inputMode"];
}) {
  const { label, name, ...rest } = props;
  return (
    <label className="block">
      <span className="block text-xs font-semibold text-brand-black uppercase tracking-wider mb-1.5">{label}</span>
      <input
        name={name}
        {...rest}
        className="w-full px-4 py-3 rounded-xl border border-stone-200 bg-white text-brand-black placeholder:text-gray-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent"
      />
    </label>
  );
}

function RadioCard(props: {
  name:  string;
  value: string;
  label: string;
  description?: string;
}) {
  const { name, value, label, description } = props;
  return (
    <label className="flex items-start gap-3 cursor-pointer rounded-xl border border-stone-200 bg-white px-4 py-3 hover:border-brand-green/50 has-[:checked]:border-brand-green has-[:checked]:ring-1 has-[:checked]:ring-brand-green">
      <input
        type="radio"
        name={name}
        value={value}
        className="mt-0.5 w-4 h-4 border-stone-300 text-brand-green focus:ring-brand-green shrink-0"
      />
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-brand-black">{label}</span>
        {description && <span className="block text-xs text-gray-500 mt-0.5 leading-relaxed">{description}</span>}
      </span>
    </label>
  );
}

/** Methodology answer options. Labels stay methodology-neutral (no
 *  trademarked method names — CLAUDE.md budget-methods rule). Both
 *  questions are optional: they pre-configure the coach's settings on
 *  approval and never block the application. */
const METHOD_OPTIONS: Array<{ value: string; label: string; description: string }> = [
  { value: "plan_ahead",          label: "Three Buckets",  description: "Fixed bills, day-to-day spending, and savings set aside for big expenses." },
  { value: "zero_based",          label: "Zero-Based",     description: "Every dollar of income assigned to a category until nothing is left over." },
  { value: "fifty_thirty_twenty", label: "50/30/20",       description: "Needs, wants, and savings at a fixed ratio." },
  { value: "custom",              label: "Custom / My own framework", description: "You'll be able to build it into Compound after approval." },
  { value: "not_sure",            label: "Not Sure Yet",   description: "No problem — you can decide after you're in." },
];

function Checkbox(props: {
  name:     string;
  required?: boolean;
  label:    React.ReactNode;
}) {
  const { name, required, label } = props;
  return (
    <label className="flex items-start gap-3 cursor-pointer">
      <input
        type="checkbox"
        name={name}
        required={required}
        className="mt-0.5 w-4 h-4 rounded border-stone-300 text-brand-green focus:ring-brand-green shrink-0"
      />
      <span className="text-sm text-gray-700 leading-relaxed">{label}</span>
    </label>
  );
}

export default function ApplyForm() {
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError]   = useState<string>("");
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const [captchaToken, setCaptchaToken] = useState<string | null>(() =>
    !siteKey ? "dev" : null,
  );

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!captchaToken) return;
    setStatus("submitting");
    setError("");
    const fd = new FormData(e.currentTarget);
    if (siteKey && captchaToken && captchaToken !== "dev") {
      fd.set("captchaToken", captchaToken);
    }
    try {
      const result: CoachApplyResult = await submitCoachApplyForm(fd);
      if (result.ok) setStatus("submitted");
      else { setError(result.error); setStatus("error"); }
    } catch (e) {
      logClientError("coach.apply_submit_failed", e, { module: "coach.apply" });
      setError("Couldn't reach the server. Check your connection and try again.");
      setStatus("error");
    }
  }

  if (status === "submitted") {
    return (
      <div className="bg-brand-green-light border border-brand-green/30 rounded-2xl p-8 text-center">
        <h2 className="text-2xl font-bold text-brand-black mb-3">Application Submitted.</h2>
        <p className="text-gray-700 leading-relaxed max-w-md mx-auto mb-5">
          We&apos;ll review your application and email you within 2 business days. No action needed on your end.
        </p>
        <Link
          href="/"
          className="inline-block px-6 py-3 rounded-xl bg-brand-green dark:bg-pine-deep text-white font-bold text-sm hover:bg-brand-green/85"
        >
          Back to home
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <Field label="Your Name" name="fullName" type="text"  required maxLength={120} placeholder="Pat Diaz" autoComplete="name" />
      <Field label="Email"     name="email"    type="email" required placeholder="you@example.com" autoComplete="email" inputMode="email" />

      <label className="block">
        <span className="block text-xs font-semibold text-brand-black uppercase tracking-wider mb-1.5">
          How Do You Currently Help People with Money? <span className="text-danger">*</span>
        </span>
        <textarea
          name="practiceDescription"
          required
          minLength={20}
          maxLength={1000}
          rows={4}
          placeholder="Tell us about your coaching practice, who you help, and how you work with clients. There's no right or wrong answer — we just want to know who you are."
          className="w-full px-4 py-3 rounded-xl border border-stone-200 bg-white text-brand-black placeholder:text-gray-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent resize-none"
        />
        <span className="text-xs text-gray-400 mt-1 block">At least 20 characters.</span>
      </label>

      <fieldset className="space-y-2">
        <legend className="text-xs font-semibold text-brand-black uppercase tracking-wider mb-1.5">
          What Budgeting Method Do You Use with Clients?{" "}
          <span className="normal-case font-normal text-gray-400">(optional)</span>
        </legend>
        {METHOD_OPTIONS.map((opt) => (
          <RadioCard key={opt.value} name="preferredBudgetMethod" value={opt.value} label={opt.label} description={opt.description} />
        ))}
        <p className="text-xs text-gray-400">
          Helps us set up your account — we&apos;ll pre-configure your default method, and you can change it any time.
        </p>
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-xs font-semibold text-brand-black uppercase tracking-wider mb-1.5">
          Do You Want Clients to Choose Their Own Method?{" "}
          <span className="normal-case font-normal text-gray-400">(optional)</span>
        </legend>
        <RadioCard
          name="clientChoice"
          value="same"
          label="I use the same method with all clients"
        />
        <RadioCard
          name="clientChoice"
          value="choice"
          label="I let clients choose what works best for them"
        />
      </fieldset>

      <fieldset className="space-y-3 rounded-xl border border-stone-200 bg-stone-50 p-4">
        <legend className="px-2 text-xs font-semibold text-brand-black uppercase tracking-wider">
          Agreements
        </legend>
        <Checkbox
          name="acceptTerms"
          required
          label={
            <>
              I have read and agree to the{" "}
              <a href="/terms" target="_blank" rel="noopener noreferrer" className="text-brand-green font-medium underline">
                Terms &amp; Conditions
              </a>
              .
            </>
          }
        />
        <Checkbox
          name="acceptPrivacy"
          required
          label={
            <>
              I have read and agree to the{" "}
              <a href="/privacy" target="_blank" rel="noopener noreferrer" className="text-brand-green font-medium underline">
                Privacy Policy
              </a>
              , including how Make It Compound stores and processes the data of clients I connect to my dashboard.
            </>
          }
        />
        <Checkbox
          name="acceptCoachAgreement"
          required
          label={
            <>
              I have read and agree to the{" "}
              <a href="/terms#coach-agreement" target="_blank" rel="noopener noreferrer" className="text-brand-green font-medium underline">
                Coach Agreement
              </a>
              . I will provide coaching services only — not regulated financial advice, investment management, tax preparation, or legal counsel — unless separately licensed, and I will use client data exclusively to inform my coaching engagement with that client.
            </>
          }
        />
      </fieldset>

      {error && (
        <p className="text-sm text-danger bg-danger-soft border border-danger/30 rounded-xl px-4 py-3" role="alert">
          {error}
        </p>
      )}

      {siteKey && (
        <Turnstile
          siteKey={siteKey}
          onSuccess={(token) => setCaptchaToken(token)}
          onExpire={() => setCaptchaToken(null)}
          onError={() => {
            setCaptchaToken(null);
            setError("Couldn't load the verification challenge. Refresh the page and try again.");
            setStatus("error");
          }}
          options={{ theme: "light" }}
        />
      )}

      <button
        type="submit"
        disabled={status === "submitting" || !captchaToken}
        className="w-full px-6 py-4 rounded-xl bg-brand-green dark:bg-pine-deep text-white font-bold text-sm hover:bg-brand-green/85 disabled:opacity-60"
      >
        {status === "submitting" ? "Submitting application…" : "Submit Application"}
      </button>
      <p className="text-xs text-gray-500 text-center">
        We review every application and respond within 2 business days.
      </p>
    </form>
  );
}
