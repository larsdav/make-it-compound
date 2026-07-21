"use client";

/**
 * HSA Vault client — the shoebox for qualified medical expenses paid out of
 * pocket, tracked as future tax-free reimbursement claims. REST-only surface
 * (receipts rule, specs/financial-planning.md §HSA vault) — every mutation
 * hits /api/hsa/reimbursables directly, then `router.refresh()` reloads the
 * server-rendered summary + list. Mirrors the /app/taxes + /app/retirement
 * page shell (PageShell/PageHeader/Card/StatGrid) and the interest/retirement
 * pages' fetch+toast+refresh mutation pattern.
 */

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { toast } from "sonner";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import Card from "@/components/ui/Card";
import StatGrid from "@/components/ui/StatGrid";
import Stat from "@/components/ui/Stat";
import EmptyState from "@/components/ui/EmptyState";
import Button from "@/components/ui/Button";
import Dialog from "@/components/ui/Dialog";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import Input from "@/components/ui/Input";
import Textarea from "@/components/ui/Textarea";
import MoneyInput from "@/components/ui/MoneyInput";
import { fmtCents } from "@/lib/format";

export interface HsaClaim {
  id:            string;
  transactionId: string | null;
  attachmentId:  string | null;
  amountCents:   number;
  serviceDate:   string; // YYYY-MM-DD
  provider:      string | null;
  status:        "unreimbursed" | "reimbursed";
  reimbursedAt:  string | null;
  notes:         string | null;
}

export interface HsaVaultSummaryProps {
  unreimbursedCents: number;
  unreimbursedCount: number;
  reimbursedCents:   number;
  hsaAccounts:       { id: string; name: string; balanceCents: number }[];
}

function fmtServiceDate(iso: string): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric",
  });
}

/** Server errors already carry a plain-English `error` message
 *  (lib/api-error.ts's apiError()) — never surface the `code` slug. */
async function readError(res: Response): Promise<string> {
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  return json.error ?? "Something went wrong. Please try again.";
}

export default function HsaVaultClient({
  summary,
  claims,
}: {
  summary: HsaVaultSummaryProps;
  claims:  HsaClaim[];
}) {
  const [addOpen, setAddOpen] = useState(false);

  const unreimbursed = claims.filter((c) => c.status === "unreimbursed");
  const reimbursed   = claims.filter((c) => c.status === "reimbursed");

  return (
    <PageShell width="standard" className="space-y-6">
      <PageHeader
        eyebrow="HSA Vault"
        title="HSA Vault"
        description="Keep receipts for qualified medical expenses you paid out of pocket — you can reimburse yourself tax-free from your HSA any time, even years later."
        action={
          <Button type="button" variant="primary" size="sm" onClick={() => setAddOpen(true)}>
            Add expense
          </Button>
        }
      />

      {/* Headline stat band */}
      <Card bordered className="p-5">
        <StatGrid cols={3} baseCols={2}>
          <Stat label="Reimbursable today" value={fmtCents(summary.unreimbursedCents)} tone="brand" size="lg" />
          <Stat label="Open claims" value={summary.unreimbursedCount} />
          <Stat label="Lifetime reimbursed" value={fmtCents(summary.reimbursedCents)} />
        </StatGrid>

        {summary.hsaAccounts.length > 0 ? (
          <p className="mt-4 text-xs text-gray-500 dark:text-ink-50/65">
            Your HSA{summary.hsaAccounts.length > 1 ? "s" : ""}:{" "}
            {summary.hsaAccounts.map((a, i) => (
              <span key={a.id}>
                {i > 0 && " · "}
                <span className="font-semibold text-brand-black dark:text-ink-50">{a.name}</span>{" "}
                ({fmtCents(a.balanceCents)})
              </span>
            ))}
          </p>
        ) : (
          <p className="mt-4 text-xs text-gray-500 dark:text-ink-50/65">
            Tag an account as your HSA under{" "}
            <Link href="/app/accounts" className="font-semibold text-brand-green dark:text-mint hover:underline">
              Accounts
            </Link>{" "}
            to see its balance here.
          </p>
        )}
      </Card>

      {/* Download packet */}
      <div className="flex justify-end">
        <a
          href="/api/hsa/packet"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-green dark:text-mint hover:underline"
        >
          <span aria-hidden="true">⬇</span> Download packet (PDF)
        </a>
      </div>

      {/* Claims list */}
      {claims.length === 0 ? (
        <Card bordered>
          <EmptyState
            title="No expenses in your vault yet"
            description="Add a manual expense below, or tag a purchase as HSA-reimbursable from its transaction detail page."
            action={
              <Button type="button" variant="primary" size="sm" onClick={() => setAddOpen(true)}>
                Add expense
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="space-y-6">
          {unreimbursed.length > 0 && <ClaimGroup title="Unreimbursed" claims={unreimbursed} />}
          {reimbursed.length > 0 && <ClaimGroup title="Reimbursed" claims={reimbursed} />}
        </div>
      )}

      {/* Educational footnote — informational only, never advice */}
      <p className="text-xs text-gray-400 text-center px-4">
        Save your receipts for as long as your HSA is open — the IRS lets you reimburse a qualified
        expense from your HSA in any later year, as long as the expense happened after the account
        was established and you keep the documentation. This vault is that record.{" "}
        <strong>This is a record-keeping tool, not tax advice.</strong>
      </p>

      <AddExpenseDialog open={addOpen} onClose={() => setAddOpen(false)} />
    </PageShell>
  );
}

// ── Subcomponents ───────────────────────────────────────────────────────────

function ClaimGroup({ title, claims }: { title: string; claims: HsaClaim[] }) {
  return (
    <div className="space-y-3">
      <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 uppercase tracking-wide px-1">
        {title} ({claims.length})
      </h2>
      <div className="space-y-2">
        {claims.map((c) => (
          <ClaimRow key={c.id} claim={c} />
        ))}
      </div>
    </div>
  );
}

function ClaimRow({ claim }: { claim: HsaClaim }) {
  const router = useRouter();
  const [statusPending, startStatusTransition] = useTransition();
  const [deletePending, startDeleteTransition] = useTransition();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const pending = statusPending || deletePending;
  const label = claim.provider ?? "this expense";

  function toggleStatus() {
    const nextStatus = claim.status === "unreimbursed" ? "reimbursed" : "unreimbursed";
    startStatusTransition(async () => {
      try {
        const res = await fetch(`/api/hsa/reimbursables/${claim.id}`, {
          method:  "PATCH",
          headers: { "Content-Type": "application/json" },
          body:    JSON.stringify({ status: nextStatus }),
        });
        if (!res.ok) { toast.error(await readError(res)); return; }
        toast.success(nextStatus === "reimbursed" ? "Marked reimbursed" : "Marked unreimbursed");
        router.refresh();
      } catch {
        toast.error("Couldn't reach the server. Check your connection and try again.");
      }
    });
  }

  function remove() {
    startDeleteTransition(async () => {
      try {
        const res = await fetch(`/api/hsa/reimbursables/${claim.id}`, { method: "DELETE" });
        if (!res.ok) { toast.error(await readError(res)); return; }
        toast.success("Removed from your HSA vault");
        setConfirmOpen(false);
        router.refresh();
      } catch {
        toast.error("Couldn't reach the server. Check your connection and try again.");
      }
    });
  }

  return (
    <Card bordered className="px-4 sm:px-5 py-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-semibold text-brand-black dark:text-ink-50">
              {claim.provider ?? "Medical expense"}
            </span>
            {claim.attachmentId && (
              <a
                href={`/api/attachments/${claim.attachmentId}`}
                target="_blank"
                rel="noopener"
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-brand-green dark:text-mint hover:underline"
              >
                <span aria-hidden="true">📎</span> Receipt
              </a>
            )}
          </div>
          <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5 tabular-nums">
            {fmtServiceDate(claim.serviceDate)}
            {claim.status === "reimbursed" && claim.reimbursedAt && (
              <> · reimbursed {fmtServiceDate(claim.reimbursedAt.slice(0, 10))}</>
            )}
          </p>
          {claim.notes && (
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1 italic">{claim.notes}</p>
          )}
        </div>
        <div className="text-right shrink-0">
          <p className="text-sm font-bold text-brand-black dark:text-ink-50 tabular-nums">
            {fmtCents(claim.amountCents)}
          </p>
          <div className="mt-1.5 flex items-center gap-3 justify-end">
            <button
              type="button"
              onClick={toggleStatus}
              disabled={pending}
              aria-label={claim.status === "unreimbursed" ? `Mark ${label} reimbursed` : `Undo reimbursed status for ${label}`}
              className="text-xs font-semibold text-brand-green dark:text-mint hover:underline disabled:opacity-50"
            >
              {statusPending ? "Saving…" : claim.status === "unreimbursed" ? "Mark reimbursed" : "Undo"}
            </button>
            <button
              type="button"
              onClick={() => setConfirmOpen(true)}
              disabled={pending}
              aria-label={`Remove ${label}`}
              className="text-xs font-semibold text-rose-500 hover:underline disabled:opacity-50"
            >
              Remove
            </button>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={remove}
        title="Remove this expense?"
        confirmLabel="Remove"
        loading={deletePending}
      >
        This removes the claim from your HSA vault. The transaction and any receipt are left untouched.
      </ConfirmDialog>
    </Card>
  );
}

function AddExpenseDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [amountCents, setAmountCents] = useState<number | null>(null);
  const [serviceDate, setServiceDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [provider, setProvider] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setAmountCents(null);
    setServiceDate(new Date().toISOString().slice(0, 10));
    setProvider("");
    setNotes("");
    setError(null);
  }

  function handleClose() {
    if (pending) return;
    reset();
    onClose();
  }

  function submit() {
    setError(null);
    if (amountCents == null || amountCents <= 0) {
      setError("Enter an amount greater than $0.");
      return;
    }
    if (!serviceDate) {
      setError("Enter the date of service.");
      return;
    }
    startTransition(async () => {
      try {
        const res = await fetch("/api/hsa/reimbursables", {
          method:  "POST",
          headers: { "Content-Type": "application/json" },
          body:    JSON.stringify({
            amountCents,
            serviceDate,
            provider: provider.trim() || undefined,
            notes:    notes.trim() || undefined,
          }),
        });
        if (!res.ok) { setError(await readError(res)); return; }
        toast.success("Expense added to your HSA vault");
        reset();
        onClose();
        router.refresh();
      } catch {
        setError("Couldn't reach the server. Check your connection and try again.");
      }
    });
  }

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title="Add HSA expense"
      footer={
        <>
          <Button type="button" variant="neutral" size="sm" onClick={handleClose} disabled={pending}>
            Cancel
          </Button>
          <Button type="button" variant="primary" size="sm" onClick={submit} loading={pending}>
            {pending ? "Saving…" : "Add expense"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <MoneyInput label="Amount" valueCents={amountCents} onChangeCents={setAmountCents} required />
        <Input
          label="Date of service"
          type="date"
          value={serviceDate}
          onChange={(e) => setServiceDate(e.target.value)}
          max={new Date().toISOString().slice(0, 10)}
          required
        />
        <Input
          label="Provider (optional)"
          value={provider}
          onChange={(e) => setProvider(e.target.value)}
          maxLength={120}
          placeholder="e.g. Riverside Pediatrics"
        />
        <Textarea
          label="Notes (optional)"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          maxLength={500}
          rows={3}
          placeholder="What was this for?"
        />
        {error && <p className="text-xs text-danger">{error}</p>}
        <p className="text-xs text-gray-500 dark:text-ink-50/65">
          Prefer to tag an existing purchase instead? Open that transaction&apos;s detail page and mark it
          HSA-reimbursable from there.
        </p>
      </div>
    </Dialog>
  );
}
