"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { updateCoachProfile, type ProfileFormState } from "./actions";

type Props = {
  defaults: {
    displayName: string;
    website: string;
    bookingUrl: string;
    specialties: string;
    shortBio: string;
    bio: string;
  };
};

export default function CoachProfileForm({ defaults }: Props) {
  const [state, formAction] = useActionState<ProfileFormState, FormData>(updateCoachProfile, null);
  const fieldErrors = state && !state.ok ? state.fieldErrors ?? {} : {};
  const formError   = state && !state.ok ? state.formError : null;
  const success     = state?.ok === true;

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <Field label="Display Name" name="displayName" defaultValue={defaults.displayName} required error={fieldErrors.displayName} />
      <Field label="Website"      name="website"     defaultValue={defaults.website}     error={fieldErrors.website} />
      <Field
        label="Booking URL (Calendly, Cal.com, etc.)"
        name="bookingUrl"
        defaultValue={defaults.bookingUrl}
        error={fieldErrors.bookingUrl}
      />
      <Field
        label="Specialties (comma separated, max 12)"
        name="specialties"
        defaultValue={defaults.specialties}
        error={fieldErrors.specialties}
      />
      <TextArea
        label="Short Bio (200 chars · directory card)"
        name="shortBio"
        rows={3}
        maxLength={200}
        defaultValue={defaults.shortBio}
        placeholder="A one-line pitch a stranger reads before deciding to book."
        error={fieldErrors.shortBio}
      />
      <TextArea
        label="Long Bio (4000 chars · full profile)"
        name="bio"
        rows={5}
        maxLength={4000}
        defaultValue={defaults.bio}
        error={fieldErrors.bio}
      />

      {formError && (
        <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{formError}</p>
      )}
      {success && (
        <p role="status" className="text-sm text-emerald-600 dark:text-emerald-400">Saved.</p>
      )}

      <div className="text-right">
        <SubmitButton />
      </div>
    </form>
  );
}

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="px-4 py-2 rounded-lg bg-brand-green dark:bg-pine-deep text-white font-semibold text-sm hover:bg-brand-green/85 disabled:opacity-60"
    >
      {pending ? "Saving…" : "Save profile"}
    </button>
  );
}

function Field(props: {
  label: string;
  name: string;
  defaultValue?: string;
  required?: boolean;
  error?: string;
}) {
  return (
    <label className="block">
      <span className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">{props.label}</span>
      <input
        name={props.name}
        type="text"
        defaultValue={props.defaultValue}
        required={props.required}
        aria-invalid={props.error ? true : undefined}
        className={`mt-1 block w-full rounded-lg border px-3 py-2.5 text-sm ${
          props.error ? "border-rose-400" : "border-stone-200 dark:border-white/5"
        }`}
      />
      {props.error && <span className="mt-1 block text-xs text-rose-600 dark:text-rose-400">{props.error}</span>}
    </label>
  );
}

function TextArea(props: {
  label: string;
  name: string;
  rows: number;
  maxLength: number;
  defaultValue?: string;
  placeholder?: string;
  error?: string;
}) {
  return (
    <label className="block">
      <span className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">{props.label}</span>
      <textarea
        name={props.name}
        rows={props.rows}
        maxLength={props.maxLength}
        defaultValue={props.defaultValue}
        placeholder={props.placeholder}
        aria-invalid={props.error ? true : undefined}
        className={`mt-1 block w-full rounded-lg border px-3 py-2.5 text-sm ${
          props.error ? "border-rose-400" : "border-stone-200 dark:border-white/5"
        }`}
      />
      {props.error && <span className="mt-1 block text-xs text-rose-600 dark:text-rose-400">{props.error}</span>}
    </label>
  );
}
