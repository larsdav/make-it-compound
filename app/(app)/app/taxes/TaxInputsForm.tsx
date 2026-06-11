"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { FILING_STATUS_LABELS, type FilingStatus } from "@/lib/tax/inputs";

interface Props {
  taxYear:                       number;
  filingStatus:                  FilingStatus | null;
  agiCents:                      number | null;
  mortgageInterest1098Cents:     number | null;
  studentLoanInterest1098ECents: number | null;
  scheduleCGrossCents:           number | null;
  quarterlyPaidCents:            number | null;
  charitableExtraCents:          number | null;
}

const centsToInputStr = (c: number | null): string =>
  c === null || c === undefined ? "" : (c / 100).toFixed(2);

export default function TaxInputsForm(initial: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);

  const [filingStatus, setFilingStatus] = useState<FilingStatus | "">(initial.filingStatus ?? "");
  const [agi,           setAgi]         = useState(centsToInputStr(initial.agiCents));
  const [mortgage1098,  setMortgage]    = useState(centsToInputStr(initial.mortgageInterest1098Cents));
  const [studentLoan,   setStudent]     = useState(centsToInputStr(initial.studentLoanInterest1098ECents));
  const [scheduleC,     setScheduleC]   = useState(centsToInputStr(initial.scheduleCGrossCents));
  const [quarterly,     setQuarterly]   = useState(centsToInputStr(initial.quarterlyPaidCents));
  const [charitable,    setCharitable]  = useState(centsToInputStr(initial.charitableExtraCents));

  // How many fields are filled — drives the collapsed summary line.
  const filledCount = [
    filingStatus, agi, mortgage1098, studentLoan, scheduleC, quarterly, charitable,
  ].filter((v) => v !== "" && v !== null).length;

  async function save() {
    startTransition(async () => {
      try {
        const res = await fetch("/api/tax-inputs", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            taxYear:                       initial.taxYear,
            filingStatus:                  filingStatus || null,
            agiCents:                      agi || null,
            mortgageInterest1098Cents:     mortgage1098 || null,
            studentLoanInterest1098ECents: studentLoan || null,
            scheduleCGrossCents:           scheduleC || null,
            quarterlyPaidCents:            quarterly || null,
            charitableExtraCents:          charitable || null,
          }),
        });
        if (!res.ok) { toast.error("Could not save tax inputs"); return; }
        toast.success("Saved");
        router.refresh();
      } catch {
        toast.error("Couldn't reach the server. Check your connection and try again.");
      }
    });
  }

  return (
    <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm overflow-hidden">
      <button
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between px-4 sm:px-5 py-4 text-left"
        aria-expanded={open}
      >
        <div className="min-w-0 pr-3">
          <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Your {initial.taxYear} Numbers</h2>
          <p className="text-xs text-gray-400 mt-0.5">
            {filledCount === 0
              ? "Filing status, AGI, 1098 mortgage interest, 1098-E student loan, quarterly estimates…"
              : `${filledCount} of 7 entered`}
          </p>
        </div>
        <svg
          className={`w-4 h-4 text-gray-400 transition-transform shrink-0 ${open ? "rotate-180" : ""}`}
          fill="none" stroke="currentColor" viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open && (
        <div className="border-t border-stone-100 dark:border-white/8 px-4 sm:px-5 py-5 space-y-5">
          {/* Filing status */}
          <Field label="Filing Status" hint="Drives standard-deduction comparison + SALT cap.">
            <select
              value={filingStatus}
              onChange={(e) => setFilingStatus(e.target.value as FilingStatus | "")}
              className="w-full text-sm border border-stone-200 dark:border-white/5 rounded-lg px-3 py-2 bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
            >
              <option value="">— Select —</option>
              {Object.entries(FILING_STATUS_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </Field>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5">
            <DollarField
              label="Adjusted Gross Income (AGI)"
              hint="Form 1040, line 11. Needed for the medical 7.5% floor."
              value={agi} onChange={setAgi}
            />
            <DollarField
              label="Mortgage Interest (1098 Box 1)"
              hint="Use the exact lender figure — bank-feed estimates over-count."
              value={mortgage1098} onChange={setMortgage}
            />
            <DollarField
              label="Student Loan Interest (1098-E)"
              hint="Above-the-line, capped at $2,500."
              value={studentLoan} onChange={setStudent}
            />
            <DollarField
              label="Schedule C Gross Receipts"
              hint="Self-employment income (1099-NEC + cash)."
              value={scheduleC} onChange={setScheduleC}
            />
            <DollarField
              label="Quarterly Estimated Taxes Paid"
              hint="Sum of Q1–Q4 1040-ES payments for this year."
              value={quarterly} onChange={setQuarterly}
            />
            <DollarField
              label="Additional Charitable (Non-Bank)"
              hint="Cash, non-cash (FMV), and donations missed by your feed."
              value={charitable} onChange={setCharitable}
            />
          </div>

          <div className="flex justify-end pt-2">
            <button
              onClick={save}
              disabled={pending}
              className="bg-brand-green dark:bg-pine-deep text-white text-sm font-bold px-5 py-2 rounded-xl hover:bg-brand-green/90 disabled:opacity-50"
            >
              {pending ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="text-xs font-semibold text-brand-black dark:text-ink-50">{label}</span>
      {hint && <span className="block text-[11px] text-gray-400 mb-1.5">{hint}</span>}
      {children}
    </label>
  );
}

function DollarField({ label, hint, value, onChange }: {
  label:    string;
  hint?:    string;
  value:    string;
  onChange: (v: string) => void;
}) {
  return (
    <Field label={label} hint={hint}>
      <div className="relative">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">$</span>
        <input
          type="text"
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="0.00"
          className="w-full text-sm border border-stone-200 dark:border-white/5 rounded-lg pl-7 pr-3 py-2 bg-white dark:bg-ink-750 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
        />
      </div>
    </Field>
  );
}
