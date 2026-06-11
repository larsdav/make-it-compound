"use client";

/**
 * Coach-side meeting cadence editor.
 *
 *   • Cadence + next-session datetime picker.
 *   • Server-side cron uses next_session_at to auto-email the pre-session
 *     brief 24h before. Coach gets the email + can refresh the brief from
 *     the client page.
 *   • Tooltip explains what the cron does so coaches understand the value.
 */

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { saveCadence } from "@/app/(coach)/coach/clients/[id]/cadence.actions";

interface Props {
  customerId:        string;
  initialCadence:    "weekly" | "biweekly" | "monthly" | "quarterly" | "off" | null;
  initialNextAt:     string | null;
  readOnly?:         boolean;
}

const OPTIONS: { value: NonNullable<Props["initialCadence"]>; label: string }[] = [
  { value: "weekly",    label: "Weekly" },
  { value: "biweekly",  label: "Every other week" },
  { value: "monthly",   label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "off",       label: "No schedule" },
];

function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60_000).toISOString().slice(0, 16);
}
function fromLocalInput(s: string): string | null {
  if (!s) return null;
  return new Date(s).toISOString();
}

export default function CadencePanel({ customerId, initialCadence, initialNextAt, readOnly }: Props) {
  const router = useRouter();
  const [cadence, setCadence] = useState<NonNullable<Props["initialCadence"]>>(initialCadence ?? "off");
  const [nextAt, setNextAt] = useState(toLocalInput(initialNextAt));
  const [pending, startTransition] = useTransition();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const res = await saveCadence({
        customerId,
        cadence,
        nextSessionAt: fromLocalInput(nextAt),
      });
      if (!res.ok) toast.error(res.error);
      else {
        toast.success("Cadence saved");
        router.refresh();
      }
    });
  }

  return (
    <section className="bg-white dark:bg-ink-800 rounded-2xl p-5 shadow-sm" aria-labelledby="cadence-heading">
      <h2 id="cadence-heading" className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">
        Meeting schedule
      </h2>
      <p
        className="text-xs text-gray-500 dark:text-ink-50/65 mb-4 leading-relaxed"
        title="When next_session_at is within 24h, the daily cron auto-generates the pre-session brief and emails it to you so you walk into the session prepared."
      >
        Set a cadence and the next session — once the session is less than 24 hours away, we&apos;ll email you the pre-session brief (the hourly cron picks it up on the next tick).
      </p>
      <form onSubmit={submit} className="space-y-3">
        <label className="block">
          <span className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">Cadence</span>
          <select
            value={cadence}
            onChange={(e) => setCadence(e.target.value as typeof cadence)}
            disabled={readOnly}
            className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-white/5 px-3 py-2 text-sm bg-white dark:bg-ink-900 text-brand-black dark:text-ink-50"
          >
            {OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider">Next Session</span>
          <input
            type="datetime-local"
            value={nextAt}
            onChange={(e) => setNextAt(e.target.value)}
            disabled={readOnly || cadence === "off"}
            min={new Date().toISOString().slice(0, 16)}
            className="mt-1 block w-full rounded-lg border border-stone-200 dark:border-white/5 px-3 py-2 text-sm bg-white dark:bg-ink-900 text-brand-black dark:text-ink-50"
          />
        </label>
        {!readOnly && (
          <div className="text-right">
            <button
              type="submit"
              disabled={pending}
              className="min-h-[36px] px-4 py-2 rounded-lg bg-brand-green dark:bg-pine-deep text-white text-sm font-semibold hover:bg-brand-green/85 disabled:opacity-50"
            >
              {pending ? "Saving…" : "Save"}
            </button>
          </div>
        )}
      </form>
    </section>
  );
}
