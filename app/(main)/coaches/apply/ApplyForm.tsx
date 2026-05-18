"use client";

import { useState } from "react";
import { submitCoachApplyForm, type CoachApplyResult } from "./actions";

type Status = "idle" | "submitting" | "submitted" | "error";

export default function ApplyForm() {
  const [status, setStatus]   = useState<Status>("idle");
  const [error, setError]     = useState<string>("");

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
        <h2 className="text-2xl font-bold text-brand-black mb-3">Application received</h2>
        <p className="text-slate-700 leading-relaxed max-w-md mx-auto">
          We&apos;ll review your application within 1-3 business days and email you the next step at the address you provided.
        </p>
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
        label="Why do you want to join Compound for Coaches?"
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
        {status === "submitting" ? "Submitting…" : "Apply to Join"}
      </button>
      <p className="text-xs text-slate-500 text-center">
        We review every application by hand. You&apos;ll hear from us within 1-3 business days.
      </p>
    </form>
  );
}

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
        className="w-full px-4 py-3 rounded-xl border border-stone-200 text-brand-black placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent"
      />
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
        className="w-full px-4 py-3 rounded-xl border border-stone-200 text-brand-black placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent resize-y"
      />
    </label>
  );
}
