"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import {
  addSessionNote,
  editSessionNote,
  removeSessionNote,
  type NoteFormState,
} from "./actions";

export function AddNoteForm({ clientId, today }: { clientId: string; today: string }) {
  const [state, action] = useActionState<NoteFormState, FormData>(addSessionNote, null);
  const error = state && !state.ok ? state.error : null;
  return (
    <form action={action} className="space-y-3" key={state?.ok ? "reset" : "draft"}>
      <input type="hidden" name="clientId" value={clientId} />
      <label className="block">
        <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Session date</span>
        <input
          name="sessionDate"
          type="date"
          defaultValue={today}
          max={today}
          className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-gray-700 px-3 py-2 text-sm"
        />
      </label>
      <label className="block">
        <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Note</span>
        <textarea
          name="note"
          required
          minLength={1}
          maxLength={20000}
          rows={6}
          placeholder="What happened in this session? What's the plan for next?"
          className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-gray-700 px-3 py-2 text-sm resize-y"
        />
      </label>
      {error && <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{error}</p>}
      {state?.ok && <p role="status" className="text-sm text-emerald-600 dark:text-emerald-400">Saved.</p>}
      <div className="text-right">
        <SubmitButton label="Save note" pendingLabel="Saving…" />
      </div>
    </form>
  );
}

export function EditNoteForm({
  clientId,
  noteId,
  defaultNote,
}: {
  clientId: string;
  noteId: string;
  defaultNote: string;
}) {
  const [state, action] = useActionState<NoteFormState, FormData>(editSessionNote, null);
  const error = state && !state.ok ? state.error : null;
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="noteId"   value={noteId} />
      <textarea
        name="note"
        defaultValue={defaultNote}
        rows={Math.max(3, Math.min(20, defaultNote.split("\n").length + 1))}
        className="block w-full rounded-lg border border-stone-200 dark:border-gray-700 px-3 py-2 text-sm resize-y"
      />
      {error && <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{error}</p>}
      <div className="flex justify-end items-center gap-3">
        {state?.ok && <span role="status" className="text-xs text-emerald-600 dark:text-emerald-400">Saved.</span>}
        <SubmitButton label="Save changes" pendingLabel="Saving…" tone="ghost" />
      </div>
    </form>
  );
}

export function DeleteNoteForm({ clientId, noteId }: { clientId: string; noteId: string }) {
  const [state, action] = useActionState<NoteFormState, FormData>(removeSessionNote, null);
  const error = state && !state.ok ? state.error : null;
  return (
    <form action={action} className="inline-flex flex-col items-end gap-1">
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="noteId"   value={noteId} />
      <DeleteButton />
      {error && <span role="alert" className="text-xs text-rose-600 dark:text-rose-400">{error}</span>}
    </form>
  );
}

function SubmitButton({
  label,
  pendingLabel,
  tone = "primary",
}: {
  label: string;
  pendingLabel: string;
  tone?: "primary" | "ghost";
}) {
  const { pending } = useFormStatus();
  const className =
    tone === "primary"
      ? "px-4 py-2 rounded-lg bg-brand-green text-white font-semibold text-sm hover:bg-brand-green/85 disabled:opacity-60"
      : "text-xs px-3 py-1.5 rounded-lg bg-stone-100 dark:bg-gray-800 hover:bg-stone-200 disabled:opacity-60";
  return (
    <button type="submit" disabled={pending} className={className}>
      {pending ? pendingLabel : label}
    </button>
  );
}

function DeleteButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="text-xs text-slate-400 hover:text-rose-600 disabled:opacity-60"
    >
      {pending ? "Deleting…" : "Delete"}
    </button>
  );
}
