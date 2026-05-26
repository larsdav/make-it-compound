import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import TaxCategoryEditor from "./TaxCategoryEditor";
import TaxInputsForm from "./TaxInputsForm";
import YearPicker from "./YearPicker";
import { suggestTaxLines } from "@/lib/ai/tax-suggest";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { ensureSystemCategories } from "@/lib/categories/system";
import {
  getTaxInputs, defaultTaxYear, availableTaxYears,
  standardDeductionCents, saltCapCents,
  studentLoanInterestCap, medicalDeductibleCents,
  FILING_STATUS_LABELS,
} from "@/lib/tax/inputs";

export const metadata: Metadata = {
  title: "Tax Summary",
  robots: { index: false, follow: false },
};

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

function fmt0(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(cents / 100);
}

const TAX_LINE_LABELS: Record<string, string> = {
  charitable:        "Charitable contributions (Sch A)",
  medical:           "Medical expenses (Sch A)",
  state_taxes:       "State & local taxes (Sch A, SALT-capped)",
  business_expense:  "Business expenses (Sch C)",
  education:         "Education expenses",
  child_care:        "Child & dependent care",
};

export default async function TaxesPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string }>;
}) {
  const user = await getRequestUser();
  if (!user) redirect("/auth/sign-in");

  const env = await getEnvAsync();
  const sp = await searchParams;

  // Year selection — default to prior year during Jan 1–Apr 15 filing window.
  const parsedYear = sp.year ? parseInt(sp.year, 10) : NaN;
  const taxYear = Number.isFinite(parsedYear) && parsedYear >= 2000 && parsedYear <= 2100
    ? parsedYear
    : defaultTaxYear();
  const years = availableTaxYears();
  const yearStart = `${taxYear}-01-01`;
  const yearEnd   = `${taxYear}-12-31`;

  type CatRow = {
    id:       string;
    name:     string;
    icon:     string;
    color:    string;
    tax_line: string | null;
  };

  const scope = await getHouseholdReadScope(user.id, env);
  const catSc = householdScopeSql(scope, "user_id");
  const txnSc = householdScopeSql(scope, "user_id");

  // Pull everything in parallel — categories + per-category spend + tax inputs
  // + interest-paid breakdown by account subtype (for mortgage / student loan
  // hints) + top transactions per tax line (drill-down).
  const { interestId } = await ensureSystemCategories(user.id, env);

  const [categoriesRes, spendRes, inputs, interestByAcctRes] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT id, name, icon, color, tax_line
         FROM categories WHERE ${catSc.whereClause} AND is_archived = 0
         ORDER BY name`,
      )
      .bind(...catSc.binds)
      .all<CatRow>(),
    env.DB_LEDGER
      .prepare(
        `SELECT category_id, SUM(amount_cents) AS total
         FROM transactions
         WHERE ${txnSc.whereClause} AND date >= ? AND date <= ? AND amount_cents > 0
         GROUP BY category_id`,
      )
      .bind(...txnSc.binds, yearStart, yearEnd)
      .all<{ category_id: string | null; total: number }>(),
    getTaxInputs(user.id, taxYear, env),
    env.DB_LEDGER
      .prepare(
        `SELECT account_id, SUM(amount_cents) AS total
         FROM transactions
         WHERE ${txnSc.whereClause} AND category_id = ? AND date >= ? AND date <= ?
         GROUP BY account_id`,
      )
      .bind(...txnSc.binds, interestId, yearStart, yearEnd)
      .all<{ account_id: string | null; total: number }>(),
  ]);

  const rawCategories   = categoriesRes.results ?? [];
  const spendByCategory = new Map((spendRes.results ?? []).map((r) => [r.category_id, r.total]));

  // Household scope returns each member's personal copy of seeded
  // defaults — so "Charity" can appear twice (one row per member) and
  // duplicate in the "Tag categories as deductible" list. Dedupe by
  // case-insensitive name, keeping any tax_line that was set on any
  // copy, summing per-id spend across all copies for the totals later.
  // Picks the first id encountered as the canonical id for the editor
  // form; the action ALREADY writes through to all matching rows in the
  // household scope (see updateCategory in actions.ts).
  const dedupMap = new Map<string, CatRow & { mergedIds: string[] }>();
  for (const cat of rawCategories) {
    const key = cat.name.trim().toLowerCase();
    const existing = dedupMap.get(key);
    if (existing) {
      existing.mergedIds.push(cat.id);
      // Prefer a tagged tax_line over an untagged one.
      if (!existing.tax_line && cat.tax_line) existing.tax_line = cat.tax_line;
    } else {
      dedupMap.set(key, { ...cat, mergedIds: [cat.id] });
    }
  }
  const categories = Array.from(dedupMap.values());

  // Sum spend across all member copies of each deduped category so the
  // per-line totals (Charity, Medical, etc) reflect the household, not a
  // single member.
  function spendForCategory(cat: { id: string; mergedIds: string[] }): number {
    let total = 0;
    for (const id of cat.mergedIds) total += spendByCategory.get(id) ?? 0;
    return total;
  }

  // Estimate mortgage / student-loan interest from the interest category split
  // by account subtype — used as a fallback hint when the user hasn't entered
  // 1098 / 1098-E amounts yet.
  const interestAccountIds = (interestByAcctRes.results ?? [])
    .map(r => r.account_id).filter(Boolean) as string[];
  const interestEstByKind = { mortgage: 0, student: 0 };
  if (interestAccountIds.length > 0) {
    const ph = interestAccountIds.map(() => "?").join(",");
    const acctSc = householdScopeSql(scope, "user_id");
    const { results: acctRows } = await env.DB_CORE
      .prepare(`SELECT id, subtype, type FROM accounts WHERE id IN (${ph}) AND ${acctSc.whereClause}`)
      .bind(...interestAccountIds, ...acctSc.binds)
      .all<{ id: string; subtype: string | null; type: string | null }>();
    const subtypeById = new Map((acctRows ?? []).map(a => [a.id, a]));
    for (const row of interestByAcctRes.results ?? []) {
      const a = row.account_id ? subtypeById.get(row.account_id) : undefined;
      if (!a) continue;
      if (a.subtype === "mortgage" || a.subtype === "home equity") interestEstByKind.mortgage += row.total;
      else if (a.subtype === "student") interestEstByKind.student += row.total;
    }
  }

  // Group user-tagged category spend by tax line.
  const byTaxLine: Record<string, {
    label:      string;
    totalCents: number;
    categories: { id: string; name: string; icon: string; cents: number }[];
  }> = {};

  for (const cat of categories) {
    if (!cat.tax_line) continue;
    if (!TAX_LINE_LABELS[cat.tax_line]) continue; // ignore retired enum values (e.g. mortgage_interest)
    const spent = spendForCategory(cat);
    if (!byTaxLine[cat.tax_line]) {
      byTaxLine[cat.tax_line] = {
        label:      TAX_LINE_LABELS[cat.tax_line] ?? cat.tax_line,
        totalCents: 0,
        categories: [],
      };
    }
    byTaxLine[cat.tax_line]!.totalCents += spent;
    byTaxLine[cat.tax_line]!.categories.push({ id: cat.id, name: cat.name, icon: cat.icon, cents: spent });
  }

  // ── Build Schedule A itemized total with proper caps + floors ──────────────
  const fs = inputs.filingStatus;

  const charitableAuto    = byTaxLine.charitable?.totalCents ?? 0;
  const charitableExtra   = inputs.charitableExtraCents ?? 0;
  const charitableTotal   = charitableAuto + charitableExtra;

  const medicalGross      = byTaxLine.medical?.totalCents ?? 0;
  const { floorCents: medicalFloor, deductibleCents: medicalDeductible } =
    medicalDeductibleCents(medicalGross, inputs.agiCents);

  const saltGross         = byTaxLine.state_taxes?.totalCents ?? 0;
  const saltCap           = saltCapCents(fs);
  const saltApplied       = Math.min(saltGross, saltCap);

  // Mortgage interest: prefer 1098, fall back to bank-feed estimate from mortgage accounts.
  const mortgageInterest  = inputs.mortgageInterest1098Cents ?? interestEstByKind.mortgage;
  const mortgageFromForm  = inputs.mortgageInterest1098Cents !== null;

  // Student loan interest is ABOVE-the-line (not Schedule A), tracked separately.
  const studentLoanCap    = studentLoanInterestCap(fs);
  const studentLoanRaw    = inputs.studentLoanInterest1098ECents ?? interestEstByKind.student;
  const studentLoanFromForm = inputs.studentLoanInterest1098ECents !== null;
  const studentLoanApplied = Math.min(studentLoanRaw, studentLoanCap);

  const itemizedTotal = charitableTotal + medicalDeductible + saltApplied + mortgageInterest;
  const stdDeduction  = standardDeductionCents(taxYear, fs);
  const itemizedWins  = stdDeduction !== null && itemizedTotal > stdDeduction;

  // AI suggestions for untagged categories (cached 30d in KV).
  const untaggedNames = categories.filter((c) => !c.tax_line).map((c) => c.name);
  const suggestions = untaggedNames.length > 0
    ? await suggestTaxLines(user.id, untaggedNames, env)
    : {};

  // Drill-down: top 5 transactions per tax line, computed only for lines that
  // have spend. Single query per active line — could be batched but at ≤ 6
  // active lines the round-trip cost is fine (D1 is co-located).
  const activeLineCategoryIds = Object.values(byTaxLine).flatMap((g) => g.categories.map(c => c.id));
  const drillByLine: Record<string, { date: string; merchant: string; cents: number }[]> = {};
  if (activeLineCategoryIds.length > 0) {
    for (const [line, group] of Object.entries(byTaxLine)) {
      const ids = group.categories.map(c => c.id);
      if (ids.length === 0) continue;
      const ph = ids.map(() => "?").join(",");
      const drSc = householdScopeSql(scope, "user_id");
      const { results } = await env.DB_LEDGER
        .prepare(
          `SELECT date, merchant_name, name, amount_cents
             FROM transactions
            WHERE ${drSc.whereClause} AND category_id IN (${ph})
              AND date >= ? AND date <= ? AND amount_cents > 0
            ORDER BY amount_cents DESC LIMIT 5`,
        )
        .bind(...drSc.binds, ...ids, yearStart, yearEnd)
        .all<{ date: string; merchant_name: string | null; name: string; amount_cents: number }>();
      drillByLine[line] = (results ?? []).map(r => ({
        date:     r.date,
        merchant: r.merchant_name ?? r.name,
        cents:    r.amount_cents,
      }));
    }
  }

  const hasItemizedData = itemizedTotal > 0;
  const exportHref = `/api/tax-summary/export?year=${taxYear}`;

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6 sm:space-y-8">
      {/* Header + year picker */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Planning</p>
          <h1 className="text-2xl font-bold text-brand-black dark:text-white">Tax Summary — {taxYear}</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Enter your filing status + 1098s for accurate totals. This is a planning tool — always verify with a tax pro.
          </p>
        </div>
        <YearPicker current={taxYear} years={years} />
      </div>

      {/* Manual inputs */}
      <TaxInputsForm
        taxYear={taxYear}
        filingStatus={inputs.filingStatus}
        agiCents={inputs.agiCents}
        mortgageInterest1098Cents={inputs.mortgageInterest1098Cents}
        studentLoanInterest1098ECents={inputs.studentLoanInterest1098ECents}
        scheduleCGrossCents={inputs.scheduleCGrossCents}
        quarterlyPaidCents={inputs.quarterlyPaidCents}
        charitableExtraCents={inputs.charitableExtraCents}
      />

      {/* Standard vs itemized — the most important call */}
      {fs && stdDeduction !== null ? (
        <div className={`rounded-2xl shadow-sm overflow-hidden ${itemizedWins ? "bg-emerald-50 dark:bg-emerald-950/30" : "bg-amber-50 dark:bg-amber-950/20"}`}>
          <div className="px-4 sm:px-5 py-4 border-b border-stone-100/60 dark:border-gray-800">
            <p className={`text-xs font-bold uppercase tracking-wider ${itemizedWins ? "text-emerald-700 dark:text-emerald-300" : "text-amber-700 dark:text-amber-300"}`}>
              Best deduction strategy
            </p>
            <h2 className="text-lg sm:text-xl font-bold text-brand-black dark:text-white mt-0.5">
              {itemizedWins
                ? "Itemize — you beat the standard deduction"
                : "Take the standard deduction"}
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
              {FILING_STATUS_LABELS[fs]} · {taxYear}
            </p>
          </div>
          <div className="grid grid-cols-2 divide-x divide-stone-100 dark:divide-gray-800">
            <div className={`px-4 sm:px-5 py-4 ${itemizedWins ? "" : "bg-white/60 dark:bg-gray-900/40"}`}>
              <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Standard</p>
              <p className="text-lg sm:text-2xl font-bold text-brand-black dark:text-white mt-1">{fmt0(stdDeduction)}</p>
              {!itemizedWins && <p className="text-[10px] sm:text-xs font-bold text-amber-700 dark:text-amber-300 mt-1">✓ Use this</p>}
            </div>
            <div className={`px-4 sm:px-5 py-4 ${itemizedWins ? "bg-white/60 dark:bg-gray-900/40" : ""}`}>
              <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Itemized</p>
              <p className="text-lg sm:text-2xl font-bold text-brand-black dark:text-white mt-1">{fmt0(itemizedTotal)}</p>
              {itemizedWins && <p className="text-[10px] sm:text-xs font-bold text-emerald-700 dark:text-emerald-300 mt-1">✓ Use this · saves {fmt0(itemizedTotal - stdDeduction)}</p>}
            </div>
          </div>
        </div>
      ) : (
        <div className="bg-brand-cream/40 dark:bg-gray-900/40 border border-stone-200 dark:border-gray-800 rounded-2xl p-5">
          <p className="text-sm text-brand-black dark:text-white">
            <span className="font-semibold">Enter your filing status</span> above to see standard vs itemized comparison.
          </p>
        </div>
      )}

      {/* Schedule A breakdown */}
      {hasItemizedData && (
        <div className="space-y-3">
          <h2 className="text-lg font-bold text-brand-black dark:text-white px-1">Schedule A itemized — {taxYear}</h2>

          {/* Mortgage interest */}
          {mortgageInterest > 0 && (
            <DeductionCard
              title="Mortgage interest"
              note={mortgageFromForm
                ? "From your 1098 Box 1"
                : `Estimated from mortgage account interest charges — enter the 1098 Box 1 amount above for accuracy`}
              cents={mortgageInterest}
              warning={!mortgageFromForm && mortgageInterest > 0}
            />
          )}

          {/* SALT */}
          {saltGross > 0 && (
            <DeductionCard
              title="State & local taxes (SALT)"
              note={saltGross > saltCap
                ? `${fmt(saltGross)} paid · capped at ${fmt(saltCap)}`
                : "Within the SALT cap"}
              cents={saltApplied}
              cappedFrom={saltGross > saltCap ? saltGross : undefined}
            >
              {drillByLine.state_taxes && drillByLine.state_taxes.length > 0 && (
                <DrillDown rows={drillByLine.state_taxes} />
              )}
            </DeductionCard>
          )}

          {/* Charitable */}
          {charitableTotal > 0 && (
            <DeductionCard
              title="Charitable contributions"
              note={charitableExtra > 0
                ? `${fmt(charitableAuto)} from your feed + ${fmt(charitableExtra)} manual`
                : "Review for ineligible gifts (e.g. GoFundMe, family gifts)"}
              cents={charitableTotal}
            >
              {drillByLine.charitable && drillByLine.charitable.length > 0 && (
                <DrillDown rows={drillByLine.charitable} />
              )}
            </DeductionCard>
          )}

          {/* Medical */}
          {medicalGross > 0 && (
            <DeductionCard
              title="Medical expenses"
              note={inputs.agiCents
                ? `${fmt(medicalGross)} gross · 7.5%-of-AGI floor: ${fmt(medicalFloor)}`
                : "Enter AGI above to apply the 7.5% floor"}
              cents={medicalDeductible}
              cappedFrom={medicalDeductible < medicalGross ? medicalGross : undefined}
            >
              {drillByLine.medical && drillByLine.medical.length > 0 && (
                <DrillDown rows={drillByLine.medical} />
              )}
            </DeductionCard>
          )}

          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm px-4 sm:px-5 py-3.5 flex items-center justify-between">
            <span className="text-sm font-bold text-brand-black dark:text-white">Total itemized</span>
            <span className="text-base font-bold text-brand-black dark:text-white">{fmt(itemizedTotal)}</span>
          </div>
        </div>
      )}

      {/* Above-the-line: student loan interest */}
      {studentLoanRaw > 0 && (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-4 sm:p-5">
          <p className="text-xs font-bold text-sky-700 dark:text-sky-300 uppercase tracking-wider mb-1">Above-the-line adjustment</p>
          <h3 className="text-sm font-bold text-brand-black dark:text-white">Student loan interest (1098-E)</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {studentLoanFromForm ? "From your 1098-E" : "Estimated from student loan account interest charges"} ·
            capped at {fmt0(studentLoanCap)}
          </p>
          <div className="mt-3 flex items-baseline justify-between">
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {studentLoanRaw > studentLoanCap ? `${fmt(studentLoanRaw)} paid` : null}
            </span>
            <span className="text-lg font-bold text-brand-black dark:text-white">{fmt(studentLoanApplied)}</span>
          </div>
        </div>
      )}

      {/* Self-employed: Schedule C + estimated taxes */}
      {(inputs.scheduleCGrossCents || inputs.quarterlyPaidCents) && (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-4 sm:p-5 space-y-3">
          <h3 className="text-sm font-bold text-brand-black dark:text-white">Self-employed</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {inputs.scheduleCGrossCents !== null && (
              <Stat label="Schedule C gross receipts" cents={inputs.scheduleCGrossCents} />
            )}
            {byTaxLine.business_expense && (
              <Stat label="Tracked business expenses" cents={byTaxLine.business_expense.totalCents} />
            )}
            {inputs.quarterlyPaidCents !== null && (
              <Stat label="Quarterly estimates paid (1040-ES)" cents={inputs.quarterlyPaidCents} />
            )}
          </div>
          {drillByLine.business_expense && drillByLine.business_expense.length > 0 && (
            <DrillDown rows={drillByLine.business_expense} />
          )}
        </div>
      )}

      {/* Category tax-line editor (charitable/medical/SALT/business/etc) */}
      <TaxCategoryEditor
        categories={categories.map((c) => ({
          id:        c.id,
          name:      c.name,
          icon:      c.icon,
          color:     c.color,
          taxLine:   c.tax_line && TAX_LINE_LABELS[c.tax_line] ? c.tax_line : null,
          suggested: suggestions[c.name] ?? null,
        }))}
        taxLineLabels={TAX_LINE_LABELS}
      />

      {/* Empty state — no inputs AND no tagged categories */}
      {!hasItemizedData && !inputs.filingStatus && Object.keys(byTaxLine).length === 0 && (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6 sm:p-8 text-center space-y-3">
          <div className="text-3xl">📋</div>
          <p className="text-sm text-brand-black dark:text-white font-semibold">Start your {taxYear} summary</p>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
            Open the &ldquo;Your {taxYear} numbers&rdquo; panel above to enter your filing status and 1098s, then tag
            categories like Charity, Medical, or State Taxes as deductible.
          </p>
        </div>
      )}

      {/* CPA-ready export */}
      <div className="bg-brand-green/5 dark:bg-brand-green/10 border border-brand-green/20 rounded-2xl p-4 sm:p-5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-bold text-brand-black dark:text-white">Export for your CPA</p>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
            Itemized totals + every supporting transaction, in CSV.
          </p>
        </div>
        <Link
          href={exportHref}
          className="shrink-0 inline-flex items-center gap-1 bg-brand-green text-white text-xs font-bold px-4 py-2 rounded-xl hover:bg-brand-green/90"
          prefetch={false}
        >
          Download CSV
        </Link>
      </div>

      <p className="text-xs text-slate-400 text-center px-4">
        Totals reflect {taxYear} spending in tagged categories + manual inputs. <strong>Not tax advice</strong> — confirm with a tax professional before filing.
      </p>
    </div>
  );
}

// ── Subcomponents ─────────────────────────────────────────────────────────

function DeductionCard({
  title, note, cents, cappedFrom, warning, children,
}: {
  title:       string;
  note?:       string;
  cents:       number;
  cappedFrom?: number;
  warning?:    boolean;
  children?:   React.ReactNode;
}) {
  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm overflow-hidden">
      <div className="flex items-start justify-between gap-3 px-4 sm:px-5 py-3.5 border-b border-stone-100 dark:border-gray-800">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-brand-black dark:text-white truncate">{title}</h3>
          {note && (
            <p className={`text-[11px] mt-0.5 ${warning ? "text-amber-700 dark:text-amber-300" : "text-slate-500 dark:text-slate-400"}`}>
              {warning && "⚠ "}{note}
            </p>
          )}
        </div>
        <div className="text-right shrink-0">
          <span className="text-sm font-bold text-brand-black dark:text-white">{fmt(cents)}</span>
          {cappedFrom !== undefined && (
            <p className="text-[10px] text-slate-400 line-through">{fmt(cappedFrom)}</p>
          )}
        </div>
      </div>
      {children}
    </div>
  );
}

function DrillDown({ rows }: { rows: { date: string; merchant: string; cents: number }[] }) {
  return (
    <details className="bg-stone-50 dark:bg-gray-950/40">
      <summary className="px-4 sm:px-5 py-2 text-[11px] font-semibold text-slate-500 dark:text-slate-400 cursor-pointer hover:text-brand-black dark:hover:text-white">
        Top {rows.length} transactions →
      </summary>
      <div className="divide-y divide-stone-100 dark:divide-gray-800">
        {rows.map((r, i) => (
          <div key={i} className="flex items-center gap-3 px-4 sm:px-5 py-2">
            <span className="text-[11px] text-slate-400 shrink-0 tabular-nums">{r.date}</span>
            <span className="text-xs text-brand-black dark:text-white flex-1 truncate">{r.merchant}</span>
            <span className="text-xs font-medium text-slate-700 dark:text-slate-200 shrink-0 tabular-nums">{fmt(r.cents)}</span>
          </div>
        ))}
      </div>
    </details>
  );
}

function Stat({ label, cents }: { label: string; cents: number }) {
  return (
    <div>
      <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">{label}</p>
      <p className="text-lg font-bold text-brand-black dark:text-white mt-0.5">{fmt(cents)}</p>
    </div>
  );
}
