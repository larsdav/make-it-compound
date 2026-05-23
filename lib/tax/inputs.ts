/**
 * Tax-year inputs + computed deduction math.
 *
 * Backed by the `tax_inputs` table (migration 0014). One row per
 * (user_id, tax_year) holds filing status, AGI, 1098 mortgage interest,
 * 1098-E student loan interest, Schedule C gross, total 1040-ES paid,
 * and any manual charitable additions.
 *
 * These inputs feed the /app/taxes summary so the page can:
 *   - apply the SALT $10k cap,
 *   - apply the medical 7.5%-of-AGI floor,
 *   - compare itemized vs standard deduction,
 *   - surface mortgage / student-loan interest from authoritative 1098s
 *     instead of summing bank-feed estimates.
 */

import type { CompoundEnv } from "@/lib/db/env";

export const FILING_STATUSES = ["single", "mfj", "mfs", "hoh", "qss"] as const;
export type FilingStatus = typeof FILING_STATUSES[number];

export const FILING_STATUS_LABELS: Record<FilingStatus, string> = {
  single: "Single",
  mfj:    "Married filing jointly",
  mfs:    "Married filing separately",
  hoh:    "Head of household",
  qss:    "Qualifying surviving spouse",
};

export interface TaxInputs {
  taxYear:                       number;
  filingStatus:                  FilingStatus | null;
  agiCents:                      number | null;
  mortgageInterest1098Cents:     number | null;
  studentLoanInterest1098ECents: number | null;
  scheduleCGrossCents:           number | null;
  quarterlyPaidCents:            number | null;
  charitableExtraCents:          number | null;
  notes:                         string | null;
}

const EMPTY_INPUTS = (taxYear: number): TaxInputs => ({
  taxYear,
  filingStatus:                  null,
  agiCents:                      null,
  mortgageInterest1098Cents:     null,
  studentLoanInterest1098ECents: null,
  scheduleCGrossCents:           null,
  quarterlyPaidCents:            null,
  charitableExtraCents:          null,
  notes:                         null,
});

interface TaxInputsRow {
  filing_status:                       string | null;
  agi_cents:                           number | null;
  mortgage_interest_1098_cents:        number | null;
  student_loan_interest_1098e_cents:   number | null;
  schedule_c_gross_cents:              number | null;
  quarterly_paid_cents:                number | null;
  charitable_extra_cents:              number | null;
  notes:                               string | null;
}

export async function getTaxInputs(
  userId:  string,
  taxYear: number,
  env:     CompoundEnv,
): Promise<TaxInputs> {
  const row = await env.DB_CORE
    .prepare(
      `SELECT filing_status, agi_cents,
              mortgage_interest_1098_cents, student_loan_interest_1098e_cents,
              schedule_c_gross_cents, quarterly_paid_cents,
              charitable_extra_cents, notes
         FROM tax_inputs
        WHERE user_id = ? AND tax_year = ? LIMIT 1`,
    )
    .bind(userId, taxYear)
    .first<TaxInputsRow>();

  if (!row) return EMPTY_INPUTS(taxYear);

  const fs = row.filing_status && (FILING_STATUSES as readonly string[]).includes(row.filing_status)
    ? row.filing_status as FilingStatus
    : null;

  return {
    taxYear,
    filingStatus:                  fs,
    agiCents:                      row.agi_cents,
    mortgageInterest1098Cents:     row.mortgage_interest_1098_cents,
    studentLoanInterest1098ECents: row.student_loan_interest_1098e_cents,
    scheduleCGrossCents:           row.schedule_c_gross_cents,
    quarterlyPaidCents:            row.quarterly_paid_cents,
    charitableExtraCents:          row.charitable_extra_cents,
    notes:                         row.notes,
  };
}

export async function upsertTaxInputs(
  userId:  string,
  taxYear: number,
  patch:   Partial<Omit<TaxInputs, "taxYear">>,
  env:     CompoundEnv,
): Promise<void> {
  // Read-then-merge-then-write. The table is at most one row per user-year,
  // so a single UPSERT is cheaper than a transaction.
  const existing = await getTaxInputs(userId, taxYear, env);
  const merged: TaxInputs = { ...existing, ...patch, taxYear };

  await env.DB_CORE
    .prepare(
      `INSERT INTO tax_inputs (
         user_id, tax_year, filing_status, agi_cents,
         mortgage_interest_1098_cents, student_loan_interest_1098e_cents,
         schedule_c_gross_cents, quarterly_paid_cents,
         charitable_extra_cents, notes, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
       ON CONFLICT(user_id, tax_year) DO UPDATE SET
         filing_status                     = excluded.filing_status,
         agi_cents                         = excluded.agi_cents,
         mortgage_interest_1098_cents      = excluded.mortgage_interest_1098_cents,
         student_loan_interest_1098e_cents = excluded.student_loan_interest_1098e_cents,
         schedule_c_gross_cents            = excluded.schedule_c_gross_cents,
         quarterly_paid_cents              = excluded.quarterly_paid_cents,
         charitable_extra_cents            = excluded.charitable_extra_cents,
         notes                             = excluded.notes,
         updated_at                        = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(
      userId, taxYear,
      merged.filingStatus,
      merged.agiCents,
      merged.mortgageInterest1098Cents,
      merged.studentLoanInterest1098ECents,
      merged.scheduleCGrossCents,
      merged.quarterlyPaidCents,
      merged.charitableExtraCents,
      merged.notes,
    )
    .run();
}

// ── Tax math ─────────────────────────────────────────────────────────────

/**
 * IRS standard deduction by filing status & tax year (USD cents).
 * Values published in IRS Rev-Proc inflation adjustments. 2026 figures are
 * the official IRS Rev-Proc 2025-32 amounts; earlier years are historical.
 */
const STANDARD_DEDUCTIONS: Record<number, Record<FilingStatus, number>> = {
  2024: { single: 14_600_00, mfj: 29_200_00, mfs: 14_600_00, hoh: 21_900_00, qss: 29_200_00 },
  2025: { single: 15_000_00, mfj: 30_000_00, mfs: 15_000_00, hoh: 22_500_00, qss: 30_000_00 },
  2026: { single: 16_100_00, mfj: 32_200_00, mfs: 16_100_00, hoh: 24_150_00, qss: 32_200_00 },
};

export function standardDeductionCents(year: number, fs: FilingStatus | null): number | null {
  if (!fs) return null;
  const yr = STANDARD_DEDUCTIONS[year] ?? STANDARD_DEDUCTIONS[2026]!;
  return yr[fs];
}

/** SALT cap (state & local tax deduction) — $10,000 (MFS: $5,000). */
export function saltCapCents(fs: FilingStatus | null): number {
  if (fs === "mfs") return 5_000_00;
  return 10_000_00;
}

/** Student loan interest above-the-line cap — $2,500/yr (MFS: $0). */
export function studentLoanInterestCap(fs: FilingStatus | null): number {
  if (fs === "mfs") return 0;
  return 2_500_00;
}

/**
 * Medical expenses are deductible only above 7.5% of AGI.
 * Returns the deductible portion in cents (≥ 0).
 */
export function medicalDeductibleCents(grossMedicalCents: number, agiCents: number | null): {
  floorCents:      number;
  deductibleCents: number;
} {
  if (!agiCents || agiCents <= 0) {
    return { floorCents: 0, deductibleCents: 0 };
  }
  const floor = Math.round(agiCents * 0.075);
  const deductible = Math.max(0, grossMedicalCents - floor);
  return { floorCents: floor, deductibleCents: deductible };
}

/**
 * Pick the best default tax year to show.
 *
 * Tax filing season runs Jan 1 – Apr 15 of the year AFTER the tax year.
 * During that window, default to the prior year (what they're actually
 * filing). Outside that window, default to the current calendar year
 * (what they're tracking for next year's return).
 */
export function defaultTaxYear(now: Date = new Date()): number {
  const calendarYear = now.getUTCFullYear();
  const month        = now.getUTCMonth(); // 0-11
  const day          = now.getUTCDate();
  // Jan 1 – Apr 15: prior year
  if (month < 3) return calendarYear - 1;
  if (month === 3 && day <= 15) return calendarYear - 1;
  return calendarYear;
}

/** List of years to expose in the year-picker dropdown (most recent first). */
export function availableTaxYears(now: Date = new Date()): number[] {
  const cur = now.getUTCFullYear();
  return [cur, cur - 1, cur - 2, cur - 3];
}
