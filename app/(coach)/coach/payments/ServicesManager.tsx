"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { saveCoachServiceAction, archiveCoachServiceAction } from "./payments.actions";
import { formatMoney, serviceKindLabel } from "./display";
import { logClientError } from "@/lib/log-client";
import Card from "@/components/ui/Card";
import Input from "@/components/ui/Input";
import Select from "@/components/ui/Select";
import Textarea from "@/components/ui/Textarea";
import MoneyInput from "@/components/ui/MoneyInput";
import Button from "@/components/ui/Button";
import Alert from "@/components/ui/Alert";
import type { CoachServiceResponse } from "@/schemas/api/responses";

type Kind = "one_off" | "package" | "recurring";

export default function ServicesManager({
  initialServices,
}: {
  initialServices: CoachServiceResponse[];
}) {
  const router = useRouter();
  const services = initialServices.filter((s) => !s.archivedAt);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [kind, setKind] = useState<Kind>("one_off");
  const [interval, setInterval] = useState<"month" | "year">("month");
  const [amountCents, setAmountCents] = useState<number | null>(null);
  const [status, setStatus] = useState<"idle" | "saving" | "error">("idle");
  const [error, setError] = useState("");

  const [pending, startTransition] = useTransition();
  const [busyId, setBusyId] = useState<string | null>(null);
  // Inline two-step confirm before archiving — mirrors HouseholdMembersPanel's
  // confirmLeave pattern. Archiving stops future invoice generation for a
  // recurring retainer, so a stray click shouldn't silently do that.
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!name.trim()) { setError("Name is required."); setStatus("error"); return; }
    if (amountCents == null) { setError("Enter an amount."); setStatus("error"); return; }
    setStatus("saving");
    try {
      const res = await saveCoachServiceAction({
        name: name.trim(),
        description: description.trim() || undefined,
        kind,
        amountCents,
        recurringInterval: kind === "recurring" ? interval : undefined,
      });
      if (res.ok) {
        setName(""); setDescription(""); setKind("one_off"); setAmountCents(null); setStatus("idle");
        router.refresh();
      } else {
        setError(res.error); setStatus("error");
      }
    } catch (err) {
      logClientError("coach.service_save_failed", err, { module: "coach.payments" });
      setError("Couldn't reach the server. Please try again."); setStatus("error");
    }
  }

  function archive(serviceId: string) {
    setConfirmingId(null);
    setBusyId(serviceId);
    startTransition(async () => {
      try {
        const res = await archiveCoachServiceAction({ serviceId });
        if (res.ok) {
          toast.success("Service archived");
          router.refresh();
        } else {
          setError(res.error);
        }
      } catch {
        setError("Couldn't reach the server. Please try again.");
      } finally {
        setBusyId(null);
      }
    });
  }

  return (
    <div className="space-y-6">
      {services.length > 0 && (
        <Card bordered className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[440px] text-sm">
              <thead className="bg-stone-50 dark:bg-ink-750 text-xs uppercase text-gray-500 dark:text-ink-50/65">
                <tr>
                  <th className="text-left px-5 py-3">Name</th>
                  <th className="text-left px-5 py-3">Type</th>
                  <th className="text-left px-5 py-3">Amount</th>
                  <th className="text-right px-5 py-3"></th>
                </tr>
              </thead>
              <tbody>
                {services.map((s) => (
                  <tr key={s.id} className="border-t border-stone-100 dark:border-white/8">
                    <td className="px-5 py-4 text-brand-black dark:text-ink-50">
                      {s.name}
                      {s.description && (
                        <span className="block text-xs text-gray-400 dark:text-ink-50/50 truncate max-w-[240px]">{s.description}</span>
                      )}
                    </td>
                    <td className="px-5 py-4 text-gray-500 dark:text-ink-50/65">{serviceKindLabel(s.kind, s.recurringInterval)}</td>
                    <td className="px-5 py-4 tabular-nums text-brand-black dark:text-ink-50">{formatMoney(s.amountCents, s.currency)}</td>
                    <td className="px-5 py-4 text-right">
                      {confirmingId === s.id ? (
                        <div className="inline-flex items-center gap-2">
                          <span className="text-xs text-gray-500 dark:text-ink-50/65">Archive?</span>
                          <button
                            type="button"
                            disabled={pending && busyId === s.id}
                            onClick={() => archive(s.id)}
                            className="text-xs font-semibold text-rose-600 hover:underline disabled:opacity-50"
                          >
                            {pending && busyId === s.id ? "Archiving…" : "Yes, archive"}
                          </button>
                          <button
                            type="button"
                            disabled={pending && busyId === s.id}
                            onClick={() => setConfirmingId(null)}
                            className="text-xs text-gray-400 hover:text-brand-black dark:hover:text-ink-50 disabled:opacity-50"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={pending && busyId === s.id}
                          onClick={() => setConfirmingId(s.id)}
                          className="text-xs font-semibold text-rose-600 hover:underline disabled:opacity-50"
                        >
                          Archive
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Card bordered className="p-6">
        <h3 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-4">Add a Service</h3>
        <form onSubmit={handleSave} className="space-y-4 max-w-lg">
          <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} placeholder="90-day program" />
          <Textarea label="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} rows={2} maxLength={2000} />
          <div className="grid grid-cols-2 gap-4">
            <Select label="Type" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
              <option value="one_off">One-off</option>
              <option value="package">Package</option>
              <option value="recurring">Recurring retainer</option>
            </Select>
            {kind === "recurring" && (
              <Select label="Bills every" value={interval} onChange={(e) => setInterval(e.target.value as "month" | "year")}>
                <option value="month">Month</option>
                <option value="year">Year</option>
              </Select>
            )}
          </div>
          <MoneyInput label="Amount" valueCents={amountCents} onChangeCents={setAmountCents} required />

          {kind === "recurring" && (
            <Alert variant="info" className="text-xs">
              A retainer auto-generates a fresh invoice each {interval} and reminds your
              client. Compound doesn&apos;t charge the card — you still collect through your link.
            </Alert>
          )}

          {error && <Alert variant="danger">{error}</Alert>}

          <Button type="submit" variant="primary" loading={status === "saving"}>
            {status === "saving" ? "Saving…" : "Save service"}
          </Button>
        </form>
      </Card>
    </div>
  );
}
