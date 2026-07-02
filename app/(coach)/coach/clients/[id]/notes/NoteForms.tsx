"use client";

import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";
import {
  noteTemplates,
  sessionTypeForNote,
  SESSION_TYPE_LABELS,
  type SessionNoteType,
} from "@/packages/shared/noteTemplates";
import {
  addSessionNote,
  editSessionNote,
  removeSessionNote,
  type NoteFormState,
} from "./actions";

const TEMPLATE_OPTIONS: { key: Exclude<SessionNoteType, "adhoc">; label: string }[] = [
  { key: "initial", label: "Initial Assessment" },
  { key: "checkin", label: "Monthly Check-in" },
  { key: "goal-review", label: "Goal Review" },
];

export function AddNoteForm({ clientId, today }: { clientId: string; today: string }) {
  const [state, action] = useActionState<NoteFormState, FormData>(addSessionNote, null);
  const error = state && !state.ok ? state.error : null;
  return (
    // key remounts the form on success, resetting both fields and draft state
    <form action={action} className="space-y-3" key={state?.ok ? "reset" : "draft"}>
      <input type="hidden" name="clientId" value={clientId} />
      <label className="block">
        <span className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Session Date</span>
        <input
          name="sessionDate"
          type="date"
          defaultValue={today}
          max={today}
          className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-white/5 px-3 py-2 text-sm"
        />
      </label>
      <NoteDraftField />
      {error && <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{error}</p>}
      {state?.ok && <p role="status" className="text-sm text-emerald-600 dark:text-emerald-400">Saved.</p>}
      <div className="text-right">
        <SubmitButton label="Save Note" pendingLabel="Saving…" />
      </div>
    </form>
  );
}

/**
 * Template picker + note textarea. Templates are a pre-fill only — the type
 * is never sent to the server; it's derived from the note's leading heading
 * (sessionTypeForNote). Once a template is picked and the coach starts
 * typing, the picker collapses to a single type chip.
 */
function NoteDraftField() {
  const [note, setNote] = useState("");
  const [templatePicked, setTemplatePicked] = useState(false);
  const [typedAfterPick, setTypedAfterPick] = useState(false);

  const collapsed = templatePicked && typedAfterPick;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-gray-500 uppercase tracking-wider">
          {collapsed ? "Session type" : "Start from a template"}
        </span>
        {collapsed ? (
          <span className="inline-block text-xs font-semibold px-3 py-1 rounded-full bg-brand-green-light text-brand-green dark:bg-ink-750 dark:text-mint">
            {SESSION_TYPE_LABELS[sessionTypeForNote(note)]}
          </span>
        ) : (
          TEMPLATE_OPTIONS.map((tpl) => (
            <button
              key={tpl.key}
              type="button"
              onClick={() => {
                setNote(noteTemplates[tpl.key]);
                setTemplatePicked(true);
                setTypedAfterPick(false);
              }}
              className="text-xs px-3 py-1.5 rounded-full border border-stone-200 dark:border-white/8 bg-stone-100 dark:bg-ink-750 hover:bg-stone-200 dark:hover:bg-ink-700"
            >
              {tpl.label}
            </button>
          ))
        )}
      </div>
      <label className="block">
        <span className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Note</span>
        <textarea
          name="note"
          required
          minLength={1}
          maxLength={20000}
          rows={templatePicked ? Math.max(6, note.split("\n").length + 1) : 6}
          value={note}
          onChange={(e) => {
            setNote(e.target.value);
            if (templatePicked) setTypedAfterPick(true);
          }}
          placeholder="What happened in this session? What's the plan for next?"
          className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-white/5 px-3 py-2 text-sm resize-y"
        />
      </label>
    </>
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
        className="block w-full rounded-lg border border-stone-200 dark:border-white/5 px-3 py-2 text-sm resize-y"
      />
      {error && <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{error}</p>}
      <div className="flex justify-end items-center gap-3">
        {state?.ok && <span role="status" className="text-xs text-emerald-600 dark:text-emerald-400">Saved.</span>}
        <SubmitButton label="Save Changes" pendingLabel="Saving…" tone="ghost" />
      </div>
    </form>
  );
}

export function DeleteNoteForm({ clientId, noteId }: { clientId: string; noteId: string }) {
  const [state, action] = useActionState<NoteFormState, FormData>(removeSessionNote, null);
  const error = state && !state.ok ? state.error : null;
  // Inline two-step confirm before deleting a session note (compliance work
  // product) — mirrors HouseholdMembersPanel's confirmLeave pattern.
  const [confirming, setConfirming] = useState(false);
  return (
    <form action={action} className="inline-flex flex-col items-end gap-1">
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="noteId"   value={noteId} />
      {confirming ? (
        <div className="flex items-center gap-2">
          <span className="text-xs text-gray-500 dark:text-ink-50/65">Delete this note?</span>
          <DeleteButton />
          <button
            type="button"
            onClick={() => setConfirming(false)}
            className="text-xs text-gray-400 hover:text-brand-black dark:hover:text-ink-50"
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          className="text-xs text-gray-400 hover:text-rose-600"
        >
          Delete
        </button>
      )}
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
      ? "px-4 py-2 rounded-lg bg-brand-green dark:bg-pine-deep text-white font-semibold text-sm hover:bg-brand-green/85 disabled:opacity-60"
      : "text-xs px-3 py-1.5 rounded-lg bg-stone-100 dark:bg-ink-750 hover:bg-stone-200 disabled:opacity-60";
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
      className="text-xs font-semibold text-rose-600 hover:text-rose-700 disabled:opacity-60"
    >
      {pending ? "Deleting…" : "Yes, delete"}
    </button>
  );
}
