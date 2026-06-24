/**
 * CPA-ready CSV export of the tax summary.
 *
 *   Section 1: Itemized deduction totals (after SALT cap + medical floor)
 *   Section 2: Above-the-line adjustments (student loan interest capped)
 *   Section 3: Self-employed (Sch C gross, tracked expenses, 1040-ES paid)
 *   Section 4: Every supporting transaction for each tax-line group
 *
 * Single CSV file so a user can drop the whole thing into a CPA email
 * without zipping. Filtered to the requested tax year.
 */

import { type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { apiError } from "@/lib/api-error";
import { isPlusTier, PLUS_REQUIRED_CODE } from "@/lib/billing/tier";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import {
  getTaxInputs, standardDeductionCents, saltCapCents,
  studentLoanInterestCap, medicalDeductibleCents,
  FILING_STATUS_LABELS,
} from "@/lib/tax/inputs";

const TAX_LINES = [
  "charitable", "medical", "state_taxes",
  "business_expense", "education", "child_care",
] as const;
type TaxLine = typeof TAX_LINES[number];

const LABELS: Record<TaxLine, string> = {
  charitable:       "Charitable contributions",
  medical:          "Medical expenses",
  state_taxes:      "State & local taxes",
  business_expense: "Business expenses",
  education:        "Education expenses",
  child_care:       "Child & dependent care",
};

function dollars(cents: number): string {
  return (cents / 100).toFixed(2);
}

function csvEscape(s: string): string {
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function row(...cells: (string | number)[]): string {
  return cells.map((c) => csvEscape(String(c))).join(",");
}

export async function GET(req: NextRequest): Promise<Response> {
  const user = await getApiUser();
  if (!user) return apiError(401, "Unauthorized");

  const yearStr = new URL(req.url).searchParams.get("year");
  const year = yearStr ? parseInt(yearStr, 10) : NaN;
  if (!Number.isFinite(year) || year < 2000 || year > 2100) {
    return apiError(400, "Invalid year");
  }

  const env = await getEnvAsync();

  // Compound Plus gate — tax-prep exports are a Plus feature (the in-app tax
  // SUMMARY view stays free; only the CPA-ready export is gated).
  if (!(await isPlusTier(user.id, env))) {
    return apiError(402, "Tax-prep export is a Compound Plus feature.", { code: PLUS_REQUIRED_CODE });
  }

  const inputs = await getTaxInputs(user.id, year, env);
  const scope  = await getHouseholdReadScope(user.id, env);
  const sc     = householdScopeSql(scope, "user_id");
  const yearStart = `${year}-01-01`;
  const yearEnd   = `${year}-12-31`;

  // Pull category metadata + every supporting transaction in one round-trip each.
  const [catsRes, txnsRes] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT id, name, tax_line
           FROM categories
          WHERE ${sc.whereClause} AND tax_line IS NOT NULL AND is_archived = 0`,
      )
      .bind(...sc.binds)
      .all<{ id: string; name: string; tax_line: string }>(),
    ledgerForUser(user.id, env)
      .prepare(
        `SELECT date, merchant_name, name, amount_cents, category_id
           FROM transactions
          WHERE ${sc.whereClause} AND date >= ? AND date <= ? AND amount_cents > 0
            AND category_id IS NOT NULL
          ORDER BY date ASC LIMIT 10000`,
      )
      .bind(...sc.binds, yearStart, yearEnd)
      .all<{ date: string; merchant_name: string | null; name: string; amount_cents: number; category_id: string | null }>(),
  ]);

  const taxLineByCatId = new Map<string, { name: string; taxLine: TaxLine }>();
  for (const c of catsRes.results ?? []) {
    if ((TAX_LINES as readonly string[]).includes(c.tax_line)) {
      taxLineByCatId.set(c.id, { name: c.name, taxLine: c.tax_line as TaxLine });
    }
  }

  // Aggregate spend per tax line.
  const totals: Record<TaxLine, number> = {
    charitable: 0, medical: 0, state_taxes: 0,
    business_expense: 0, education: 0, child_care: 0,
  };
  const supporting: { date: string; merchant: string; cents: number; taxLine: TaxLine; categoryName: string }[] = [];
  for (const t of txnsRes.results ?? []) {
    if (!t.category_id) continue;
    const cat = taxLineByCatId.get(t.category_id);
    if (!cat) continue;
    totals[cat.taxLine] += t.amount_cents;
    supporting.push({
      date:         t.date,
      merchant:     t.merchant_name ?? t.name,
      cents:        t.amount_cents,
      taxLine:      cat.taxLine,
      categoryName: cat.name,
    });
  }

  // Apply caps + floors.
  const fs = inputs.filingStatus;
  const saltCap = saltCapCents(fs);
  const saltApplied = Math.min(totals.state_taxes, saltCap);
  const { floorCents: medFloor, deductibleCents: medApplied } = medicalDeductibleCents(totals.medical, inputs.agiCents);
  const charitableTotal = totals.charitable + (inputs.charitableExtraCents ?? 0);
  const mortgage = inputs.mortgageInterest1098Cents ?? 0;
  const itemized = charitableTotal + medApplied + saltApplied + mortgage;
  const stdDed   = standardDeductionCents(year, fs) ?? 0;
  const slCap    = studentLoanInterestCap(fs);
  const slApplied = Math.min(inputs.studentLoanInterest1098ECents ?? 0, slCap);

  const lines: string[] = [];
  lines.push(`Tax Summary,${year}`);
  lines.push(`Filing status,${fs ? FILING_STATUS_LABELS[fs] : "Not entered"}`);
  lines.push(`AGI,${inputs.agiCents !== null ? dollars(inputs.agiCents) : ""}`);
  lines.push("");

  lines.push("ITEMIZED DEDUCTIONS (Schedule A)");
  lines.push(row("Line", "Gross", "Cap/Floor applied", "Deductible"));
  lines.push(row("Mortgage interest (1098 Box 1)", dollars(mortgage), "", dollars(mortgage)));
  lines.push(row("State & local taxes (SALT)", dollars(totals.state_taxes), `cap ${dollars(saltCap)}`, dollars(saltApplied)));
  lines.push(row("Charitable contributions", dollars(charitableTotal),
    inputs.charitableExtraCents ? `incl. ${dollars(inputs.charitableExtraCents)} manual` : "",
    dollars(charitableTotal)));
  lines.push(row("Medical expenses", dollars(totals.medical),
    inputs.agiCents ? `7.5% AGI floor ${dollars(medFloor)}` : "AGI not entered",
    dollars(medApplied)));
  lines.push(row("TOTAL itemized", "", "", dollars(itemized)));
  lines.push("");
  lines.push(row("Standard deduction", "", "", dollars(stdDed)));
  lines.push(row("Use the larger", "", "", dollars(Math.max(itemized, stdDed))));
  lines.push("");

  lines.push("ABOVE-THE-LINE ADJUSTMENTS");
  lines.push(row("Student loan interest (1098-E)",
    dollars(inputs.studentLoanInterest1098ECents ?? 0),
    `cap ${dollars(slCap)}`,
    dollars(slApplied)));
  lines.push("");

  lines.push("SELF-EMPLOYED");
  lines.push(row("Schedule C gross receipts", dollars(inputs.scheduleCGrossCents ?? 0)));
  lines.push(row("Tracked business expenses", dollars(totals.business_expense)));
  lines.push(row("Quarterly estimates paid (1040-ES)", dollars(inputs.quarterlyPaidCents ?? 0)));
  lines.push("");

  lines.push("OTHER TAX-TAGGED");
  lines.push(row("Education expenses", dollars(totals.education)));
  lines.push(row("Child & dependent care", dollars(totals.child_care)));
  lines.push("");

  lines.push("SUPPORTING TRANSACTIONS");
  lines.push(row("Date", "Tax line", "Category", "Merchant", "Amount"));
  supporting.sort((a, b) => a.taxLine.localeCompare(b.taxLine) || a.date.localeCompare(b.date));
  for (const s of supporting) {
    lines.push(row(s.date, LABELS[s.taxLine], s.categoryName, s.merchant, dollars(s.cents)));
  }

  const csv = lines.join("\n");
  return new Response(csv, {
    status: 200,
    headers: {
      "Content-Type":        "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="tax-summary-${year}.csv"`,
      "Cache-Control":       "private, no-store",
    },
  });
}
