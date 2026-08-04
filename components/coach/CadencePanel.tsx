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
import Input from "@/components/ui/Input";
import Select from "@/components/ui/Select";
import Button from "@/components/ui/Button";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

interface Props {
  customerId:        string;
  initialCadence:    "weekly" | "biweekly" | "monthly" | "quarterly" | "off" | null;
  initialNextAt:     string | null;
  readOnly?:         boolean;
}

const OPTIONS: { value: NonNullable<Props["initialCadence"]>; label: string }[] = [
  { value: "weekly",    label: "Weekly" },
  { value: "biweekly",  label: "Every Other Week" },
  { value: "monthly",   label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "off",       label: "No Schedule" },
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
      try {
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
      } catch (err) {
        logClientError("coach.cadence_save_failed", err, { module: "coach.cadence" });
        toastActionError(err, "Couldn't save the schedule. Check your connection and try again — your selections are still here.");
      }
    });
  }

  return (
    <section className="bg-white dark:bg-ink-800 rounded-2xl p-5 shadow-sm" aria-labelledby="cadence-heading">
      <h2 id="cadence-heading" className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">
        Meeting Schedule
      </h2>
      <p
        className="text-xs text-gray-500 dark:text-ink-50/65 mb-4 leading-relaxed"
        title="When next_session_at is within 24h, the daily cron auto-generates the pre-session brief and emails it to you so you walk into the session prepared."
      >
        Set a cadence and the next session — once the session is less than 24 hours away, we&apos;ll email you the pre-session brief (the hourly cron picks it up on the next tick).
      </p>
      <form onSubmit={submit} className="space-y-3">
        <Select
          label="Cadence"
          value={cadence}
          onChange={(e) => setCadence(e.target.value as typeof cadence)}
          disabled={readOnly}
        >
          {OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </Select>
        <Input
          label="Next Session"
          type="datetime-local"
          value={nextAt}
          onChange={(e) => setNextAt(e.target.value)}
          disabled={readOnly || cadence === "off"}
          min={new Date().toISOString().slice(0, 16)}
        />
        {!readOnly && (
          <div className="text-right">
            <Button type="submit" variant="primary" size="sm" loading={pending}>
              {pending ? "Saving…" : "Save"}
            </Button>
          </div>
        )}
      </form>
    </section>
  );
}
