"use client";

import { useState, useMemo } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { issueCoachInvoiceAction } from "./payments.actions";
import { logClientError } from "@/lib/log-client";
import Input from "@/components/ui/Input";
import Select from "@/components/ui/Select";
import Textarea from "@/components/ui/Textarea";
import MoneyInput from "@/components/ui/MoneyInput";
import Button from "@/components/ui/Button";
import Alert from "@/components/ui/Alert";
import type { CoachServiceResponse } from "@/schemas/api/responses";

export interface ClientOption {
  id: string;
  name: string | null;
}

/**
 * The shared "bill a client" form. Used both in the payments-page dialog (with
 * a client picker) and the client-detail sidebar (client fixed). Picking a
 * saved service prefills the amount; the coach can still override it. Issuing
 * always sends immediately (draft → sent + email + reminder).
 */
export default function IssueInvoiceForm({
  clients,
  services,
  fixedClientId,
  onDone,
}: {
  clients?: ClientOption[];
  services: CoachServiceResponse[];
  /** When set, the client is fixed (client-detail context) — no picker. */
  fixedClientId?: string;
  onDone?: () => void;
}) {
  const router = useRouter();
  const [clientId, setClientId] = useState(fixedClientId ?? clients?.[0]?.id ?? "");
  const [serviceId, setServiceId] = useState<string>("");
  const [amountCents, setAmountCents] = useState<number | null>(null);
  const [memo, setMemo] = useState("");
  const [payLinkUrl, setPayLinkUrl] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | "error">("idle");
  const [error, setError] = useState("");

  const activeServices = useMemo(() => services.filter((s) => !s.archivedAt), [services]);

  function onPickService(id: string) {
    setServiceId(id);
    const svc = activeServices.find((s) => s.id === id);
    if (svc) setAmountCents(svc.amountCents);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!clientId) { setError("Choose a client."); setStatus("error"); return; }
    if (serviceId === "" && amountCents == null) { setError("Choose a service or enter an amount."); setStatus("error"); return; }
    setStatus("saving");
    try {
      const result = await issueCoachInvoiceAction({
        clientUserId: clientId,
        serviceId:    serviceId || undefined,
        amountCents:  amountCents ?? undefined,
        memo:         memo.trim() || undefined,
        payLinkUrl:   payLinkUrl.trim() || undefined,
        send:         true,
      });
      if (result.ok) {
        toast.success("Invoice sent");
        router.refresh();
        onDone?.();
      } else {
        setError(result.error);
        setStatus("error");
      }
    } catch (err) {
      logClientError("coach.invoice_issue_failed", err, { module: "coach.payments" });
      setError("Couldn't reach the server. Check your connection and try again.");
      setStatus("error");
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {!fixedClientId && (
        <Select label="Client" value={clientId} onChange={(e) => setClientId(e.target.value)} required>
          {(clients ?? []).length === 0 && <option value="">No connected clients</option>}
          {(clients ?? []).map((c) => (
            <option key={c.id} value={c.id}>{c.name ?? "Client"}</option>
          ))}
        </Select>
      )}

      <Select
        label="Service (optional)"
        value={serviceId}
        onChange={(e) => onPickService(e.target.value)}
        hint="Pick a saved service to prefill the amount, or leave blank for a one-off."
      >
        <option value="">One-off amount</option>
        {activeServices.map((s) => (
          <option key={s.id} value={s.id}>{s.name}</option>
        ))}
      </Select>

      <MoneyInput
        label="Amount"
        valueCents={amountCents}
        onChangeCents={setAmountCents}
        required
      />

      <Input
        label="Payment link (optional)"
        type="url"
        value={payLinkUrl}
        onChange={(e) => setPayLinkUrl(e.target.value)}
        placeholder="https://paypal.me/you or your Venmo link"
        maxLength={2000}
        hint="Your client pays here — Compound doesn't process the payment."
      />

      <Textarea
        label="Memo (optional)"
        value={memo}
        onChange={(e) => setMemo(e.target.value)}
        rows={3}
        maxLength={2000}
        placeholder="What this invoice is for — shown to your client."
      />

      {error && <Alert variant="danger">{error}</Alert>}

      <div className="flex justify-end gap-2">
        {onDone && (
          <Button type="button" variant="ghost" onClick={onDone} disabled={status === "saving"}>
            Cancel
          </Button>
        )}
        <Button type="submit" variant="primary" loading={status === "saving"}>
          {status === "saving" ? "Sending…" : "Send invoice"}
        </Button>
      </div>
    </form>
  );
}
