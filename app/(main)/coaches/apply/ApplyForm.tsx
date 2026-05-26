"use client";

import { useState } from "react";
import { submitCoachApplyForm, type CoachApplyResult } from "./actions";

type Status = "idle" | "submitting" | "submitted" | "error";

function Field(props: {
  label: string;
  name:  string;
  type:  string;
  required?: boolean;
  maxLength?: number;
  min?: number;
  max?: number;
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
        className="w-full px-4 py-3 rounded-xl border border-stone-200 bg-white text-brand-black placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent"
      />
    </label>
  );
}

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
      <span className="text-sm text-slate-700 leading-relaxed">{label}</span>
    </label>
  );
}

function TextArea(props: {
  label: string;
  name:  string;
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  rows?: number;
  placeholder?: string;
}) {
  const { label, name, ...rest } = props;
  return (
    <label className="block">
      <span className="block text-xs font-semibold text-brand-black uppercase tracking-wider mb-1.5">{label}</span>
      <textarea
        name={name}
        {...rest}
        className="w-full px-4 py-3 rounded-xl border border-stone-200 bg-white text-brand-black placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent resize-y"
      />
    </label>
  );
}

export default function ApplyForm() {
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError]   = useState<string>("");

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setStatus("submitting");
    setError("");
    const result: CoachApplyResult = await submitCoachApplyForm(new FormData(e.currentTarget));
    if (result.ok) setStatus("submitted");
    else { setError(result.error); setStatus("error"); }
  }

  if (status === "submitted") {
    return (
      <div className="bg-brand-green-light border border-brand-green/30 rounded-2xl p-8 text-center">
        <h2 className="text-2xl font-bold text-brand-black mb-3">You&apos;re in.</h2>
        <p className="text-slate-700 leading-relaxed max-w-md mx-auto mb-5">
          Check your email — we sent your coach code and a link to pick a plan. You can sign in any time at{" "}
          <a href="/login" className="text-brand-green font-semibold underline">/login</a> with that email.
        </p>
        <a
          href="/login"
          className="inline-block px-6 py-3 rounded-xl bg-brand-green text-white font-bold text-sm hover:bg-brand-green/85"
        >
          Sign in to continue
        </a>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <Field label="Your name"     name="fullName" type="text"  required maxLength={120} placeholder="Pat Diaz" autoComplete="name" />
      <Field label="Email"         name="email"    type="email" required placeholder="you@example.com" autoComplete="email" inputMode="email" />
      <Field label="Website (optional)" name="website" type="url" placeholder="https://yourcoaching.example" autoComplete="url" inputMode="url" />

      <TextArea
        label="Your coaching background and credentials"
        name="background"
        required
        minLength={20}
        maxLength={4000}
        rows={4}
        placeholder="A couple of paragraphs about your background — certifications, years coaching, the kind of clients you serve."
      />

      <TextArea
        label="What are you hoping to get out of Compound?"
        name="motivation"
        required
        minLength={20}
        maxLength={4000}
        rows={3}
        placeholder="What's the pain you're solving? What would change for your clients with this tool?"
      />

      <Field
        label="How many active coaching clients do you work with today?"
        name="existingClientCount"
        type="number"
        min={0}
        max={10000}
        required
        placeholder="e.g. 12"
        inputMode="numeric"
      />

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
        <p className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-4 py-3" role="alert">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={status === "submitting"}
        className="w-full px-6 py-4 rounded-xl bg-brand-green text-white font-bold text-sm hover:bg-brand-green/85 disabled:opacity-60"
      >
        {status === "submitting" ? "Creating account…" : "Sign Up as a Coach"}
      </button>
      <p className="text-xs text-slate-500 text-center">
        Instant access. You&apos;ll get a magic-link sign-in to{" "}
        <a href="/coach/onboarding" className="underline">/coach/onboarding</a> within seconds.
      </p>
    </form>
  );
}
