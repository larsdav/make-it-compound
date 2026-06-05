/**
 * GET /api/tax-summary?year=YYYY
 *
 * Read-only year-end deduction summary consumed by the mobile Taxes screen
 * (app/(app)/taxes.tsx) and any other client that needs the aggregate
 * without the full CPA CSV (see ./export/route.ts for that).
 *
 * Numbers mirror the export route's math so the two never disagree:
 *   - per-tax-line spend is summed from categorized, positive-amount
 *     transactions in the tax year (household-scoped),
 *   - SALT cap applied to state_taxes, 7.5%-AGI floor to medical,
 *   - charitable includes the manual `charitable_extra_cents` input,
 *   - mortgage interest comes from the 1098 input (no supporting txns).
 *
 * `marginalRateBp` is the user's estimated federal marginal rate in basis
 * points (2200 = 22%), derived from filing status + AGI. Defaults to 2200
 * when those inputs haven't been entered — the screen labels the savings
 * figure as an estimate.
 *
 * Response shape (consumed by the mobile screen — keep in sync):
 *   { year, totalDeductibleCents, totalSavingsCents, marginalRateBp,
 *     lines: [{ taxLine, label, totalCents, estSavingsCents, txCount }] }
 */

import { type NextRequest, NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { unauthorized, serverError, apiError } from "@/lib/api-error";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import {
  getTaxInputs, saltCapCents, medicalDeductibleCents,
  type FilingStatus,
} from "@/lib/tax/inputs";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.tax-summary" });

// Transaction-derived tax lines (mortgage interest comes from the 1098 input).
const TX_TAX_LINES = [
  "charitable", "medical", "state_taxes",
  "business_expense", "education", "child_care",
] as const;
type TxTaxLine = typeof TX_TAX_LINES[number];

const LABELS: Record<string, string> = {
  mortgage_interest: "Mortgage interest",
  charitable:        "Charitable giving",
  medical:           "Medical & dental",
  state_taxes:       "State + local taxes",
  business_expense:  "Business expenses",
  education:         "Education",
  child_care:        "Child care",
};

// 2025 federal ordinary-income marginal brackets — upper taxable-income
// bound (cents) → marginal rate (bp). AGI is used as a taxable-income proxy
// (this is an estimate, surfaced as such). Falls through to the top bracket.
type Bracket = [upperCents: number, bp: number];
const BRACKETS_2025: Record<FilingStatus, Bracket[]> = {
  single: [[11_925_00,1000],[48_475_00,1200],[103_350_00,2200],[197_300_00,2400],[250_525_00,3200],[626_350_00,3500],[Infinity,3700]],
  mfj:    [[23_850_00,1000],[96_950_00,1200],[206_700_00,2200],[394_600_00,2400],[501_050_00,3200],[751_600_00,3500],[Infinity,3700]],
  mfs:    [[11_925_00,1000],[48_475_00,1200],[103_350_00,2200],[197_300_00,2400],[250_525_00,3200],[375_800_00,3500],[Infinity,3700]],
  hoh:    [[17_000_00,1000],[64_850_00,1200],[103_350_00,2200],[197_300_00,2400],[250_500_00,3200],[626_350_00,3500],[Infinity,3700]],
  qss:    [[23_850_00,1000],[96_950_00,1200],[206_700_00,2200],[394_600_00,2400],[501_050_00,3200],[751_600_00,3500],[Infinity,3700]],
};
const DEFAULT_RATE_BP = 2200;

function marginalRateBp(fs: FilingStatus | null, agiCents: number | null): number {
  if (!fs || agiCents == null) return DEFAULT_RATE_BP;
  const table = BRACKETS_2025[fs];
  for (const [upper, bp] of table) if (agiCents <= upper) return bp;
  return DEFAULT_RATE_BP;
}

interface TaxLineRow {
  taxLine:         string;
  label:           string;
  totalCents:      number;
  estSavingsCents: number;
  txCount:         number;
}

export async function GET(req: NextRequest): Promise<Response> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const yearStr = new URL(req.url).searchParams.get("year");
  const year = yearStr ? parseInt(yearStr, 10) : NaN;
  if (!Number.isFinite(year) || year < 2000 || year > 2100) {
    return apiError(400, "Invalid year");
  }

  try {
    const env    = await getEnvAsync();
    const inputs = await getTaxInputs(user.id, year, env);
    const scope  = await getHouseholdReadScope(user.id, env);
    const sc     = householdScopeSql(scope, "user_id");
    const yearStart = `${year}-01-01`;
    const yearEnd   = `${year}-12-31`;

    const [catsRes, txnsRes] = await Promise.all([
      env.DB_CORE
        .prepare(
          `SELECT id, tax_line FROM categories
            WHERE ${sc.whereClause} AND tax_line IS NOT NULL AND is_archived = 0`,
        )
        .bind(...sc.binds)
        .all<{ id: string; tax_line: string }>(),
      ledgerForUser(user.id, env)
        .prepare(
          `SELECT amount_cents, category_id FROM transactions
            WHERE ${sc.whereClause} AND date >= ? AND date <= ? AND amount_cents > 0
              AND category_id IS NOT NULL
            LIMIT 10000`,
        )
        .bind(...sc.binds, yearStart, yearEnd)
        .all<{ amount_cents: number; category_id: string | null }>(),
    ]);

    const taxLineByCatId = new Map<string, TxTaxLine>();
    for (const c of catsRes.results ?? []) {
      if ((TX_TAX_LINES as readonly string[]).includes(c.tax_line)) {
        taxLineByCatId.set(c.id, c.tax_line as TxTaxLine);
      }
    }

    const totals: Record<TxTaxLine, number> = {
      charitable: 0, medical: 0, state_taxes: 0,
      business_expense: 0, education: 0, child_care: 0,
    };
    const counts: Record<TxTaxLine, number> = { ...totals };
    for (const t of txnsRes.results ?? []) {
      if (!t.category_id) continue;
      const line = taxLineByCatId.get(t.category_id);
      if (!line) continue;
      totals[line] += t.amount_cents;
      counts[line] += 1;
    }

    // Apply the same caps/floors as the export route for the deductible figure.
    const fs = inputs.filingStatus;
    const saltApplied = Math.min(totals.state_taxes, saltCapCents(fs));
    const { deductibleCents: medApplied } = medicalDeductibleCents(totals.medical, inputs.agiCents);
    const charitableTotal = totals.charitable + (inputs.charitableExtraCents ?? 0);
    const mortgage = inputs.mortgageInterest1098Cents ?? 0;

    const rateBp = marginalRateBp(fs, inputs.agiCents);
    const savings = (cents: number) => Math.round((cents * rateBp) / 10000);

    const raw: { taxLine: string; totalCents: number; txCount: number }[] = [
      { taxLine: "mortgage_interest", totalCents: mortgage,                 txCount: 0 },
      { taxLine: "charitable",        totalCents: charitableTotal,          txCount: counts.charitable },
      { taxLine: "medical",           totalCents: medApplied,               txCount: counts.medical },
      { taxLine: "state_taxes",       totalCents: saltApplied,              txCount: counts.state_taxes },
      { taxLine: "business_expense",  totalCents: totals.business_expense,  txCount: counts.business_expense },
      { taxLine: "education",         totalCents: totals.education,         txCount: counts.education },
      { taxLine: "child_care",        totalCents: totals.child_care,        txCount: counts.child_care },
    ];

    const lines: TaxLineRow[] = raw
      .filter((r) => r.totalCents > 0)
      .map((r) => ({
        taxLine:         r.taxLine,
        label:           LABELS[r.taxLine] ?? r.taxLine,
        totalCents:      r.totalCents,
        estSavingsCents: savings(r.totalCents),
        txCount:         r.txCount,
      }));

    const totalDeductibleCents = lines.reduce((s, l) => s + l.totalCents, 0);
    const totalSavingsCents    = lines.reduce((s, l) => s + l.estSavingsCents, 0);

    return NextResponse.json(
      { year, totalDeductibleCents, totalSavingsCents, marginalRateBp: rateBp, lines },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    log.error("get_failed", { userId: user.id, year, err });
    return serverError();
  }
}
