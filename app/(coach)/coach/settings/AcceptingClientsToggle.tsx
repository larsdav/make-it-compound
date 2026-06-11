"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { toggleAcceptingClients, type ToggleAcceptingState } from "./actions";

export default function AcceptingClientsToggle({ accepting }: { accepting: boolean }) {
  const [state, action] = useActionState<ToggleAcceptingState, FormData>(toggleAcceptingClients, null);
  const error = state && !state.ok ? state.error : null;
  return (
    <form action={action}>
      <input type="hidden" name="accepting" value={String(!accepting)} />
      <SubmitButton accepting={accepting} />
      {error && <p role="alert" className="mt-2 text-sm text-rose-600 dark:text-rose-400">{error}</p>}
    </form>
  );
}

function SubmitButton({ accepting }: { accepting: boolean }) {
  const { pending } = useFormStatus();
  const cls = accepting
    ? "bg-rose-600 text-white hover:bg-rose-700"
    : "bg-brand-green dark:bg-pine-deep text-white hover:bg-brand-green/85";
  const label = accepting ? "Stop accepting new clients" : "Resume accepting clients";
  return (
    <button
      type="submit"
      disabled={pending}
      className={`px-4 py-2 rounded-lg font-semibold text-sm ${cls} disabled:opacity-60`}
    >
      {pending ? "Saving…" : label}
    </button>
  );
}
