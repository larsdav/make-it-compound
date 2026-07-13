/**
 * Monthly family report — pure data assembler.
 *
 * Reads from D1 (compound-core, compound-ledger) + session_notes summary +
 * weekly_wins, calls Workers AI for the headline/insight/preview, and
 * returns a typed payload that's both:
 *   • persisted to R2 at `reports/{userId}/{YYYY-MM}.json`
 *   • rendered into the monthly email HTML at send time
 *
 * Kept separate from the cron so it can be unit-tested and re-run
 * independently for a single user (e.g. admin "regenerate" button later).
 */

import type { D1Database, Ai } from "@cloudflare/workers-types";
import type { MonthlyReportListItem } from "@/schemas/api/responses";
import { z } from "zod";
import { getHouseholdReadScope, householdScopeSql, sharedResourceWhere, getHouseholdKey, type HouseholdReadScope } from "@/lib/household";
import { cashflowExclusionClauseForUsers } from "@/lib/categories/system";
import { getHouseholdScoreHistory } from "@/lib/health-score-read";
import { sumHouseholdDeclaredIncomeCents } from "@/lib/income";
import { resolveGoalCurrentCents } from "@/lib/goals";
import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { isAiOptedOut } from "@/lib/ai/opt-out";
import { aiRunGatewayOpts } from "@/lib/ai/gateway";
import { aiResponseText } from "@/lib/ai/response-text";
import { withAiBudget } from "@/lib/ai/budget";
import { getRecurringBillsForUser, recurringMonthlyEquivalentCents } from "@/lib/recurring";
import { getMethodPageContext, framedMethod, type MethodPageContext } from "@/lib/budget-methods/page-context";
import { BUDGET_METHODS, BUDGET_METHOD_INFO } from "@/lib/budget-methods/types";
import { loadHouseholdPretax } from "@/lib/savings/pretax";
import { savingsRateBasis } from "@/lib/savings-rate";
import { requirePrivateR2, r2GetPrivate, r2ListPrivate, type R2SplitEnv } from "@/lib/r2-private";
import { logger } from "@/lib/log";

const log = logger.child({ module: "reports.monthly" });

const MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

export const monthlyReportSchema = z.object({
  month:        z.string().regex(/^\d{4}-\d{2}$/),
  label:        z.string(),
  headline:     z.string(),
  totalIncomeCents: z.number().int(),
  totalSpentCents:  z.number().int(),
  totalSavedCents:  z.number().int(),
  /** Forward-looking "safe to spend this month" estimate for the month the
   *  report lands in: declared monthly income minus detected recurring bills
   *  (the fixed costs). Floored at 0. null when income isn't known. Folded into
   *  the report (no separate notification) — see the monthly-report cron. */
  // .default(null) (not bare .nullable()) so reports written before this field
  // existed (pre 2026-06-08) still parse — otherwise listMonthlyReports + the
  // [month] route silently drop every legacy report. New fields MUST follow
  // suit: .optional() or .default() so old R2 payloads keep validating.
  safeToSpendCents: z.number().int().nullable().default(null),
  topCategories:    z.array(z.object({
    name:          z.string(),
    spentCents:    z.number().int(),
    budgetedCents: z.number().int(),
    deltaCents:    z.number().int(),
  })),
  biggestWin:       z.object({ title: z.string(), narrative: z.string() }).nullable(),
  goalProgress:     z.array(z.object({
    title:          z.string(),
    currentCents:   z.number().int(),
    targetCents:    z.number().int(),
    percent:        z.number().int(),
  })),
  healthScore:      z.number().int().nullable(),
  prevHealthScore:  z.number().int().nullable(),
  coachInsight:     z.string().nullable(),
  nextMonthPreview: z.string(),
  generatedAt:      z.string(),
  /** Method framing (2026-06-12): the budget method active at generation
   *  time plus a deterministic one-line summary in that method's own terms
   *  ("Saved $400 of your $500 savings-first target", "targets 50/30/20 of
   *  $6,000/mo"). .default(null) — NOT bare .nullable() — so every report
   *  stored before this field existed still parses (see safeToSpendCents). */
  method:        z.enum(BUDGET_METHODS).nullable().default(null),
  methodName:    z.string().nullable().default(null),
  methodSummary: z.string().nullable().default(null),
  /** Whether the "top categories" rows may show an over/under-budget verdict.
   *  TRUE only for CLASSIC users (no active method) — they alone budget per
   *  transaction category via the `budgets` table. For every budget METHOD
   *  (PYF/zero-based/envelope/50-30-20/plan-ahead/custom) the classic `budgets`
   *  join is meaningless (and often stale after a method switch), so the
   *  renderers show spend alone. .default(true) so legacy R2 reports (which
   *  predate this field and were all classic-framed) keep their prior look. */
  showBudgetComparison: z.boolean().default(true),
});

export type MonthlyReport = z.infer<typeof monthlyReportSchema>;

interface AssembleDeps {
  DB_CORE:     D1Database;
  DB_LEDGER:   D1Database;
  DB_SESSIONS: D1Database;
  AI:          Ai;
}

/** Returns `{ from, to }` ISO date strings for the prior calendar month (UTC). */
export function priorMonthRange(now = new Date()): { from: string; to: string; key: string; label: string } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const end   = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return {
    from:  start.toISOString().slice(0, 10),
    to:    end.toISOString().slice(0, 10),
    key:   `${start.getUTCFullYear()}-${String(start.getUTCMonth() + 1).padStart(2, "0")}`,
    label: start.toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }),
  };
}

function reportUsd(cents: number): string {
  return `$${Math.round(cents / 100).toLocaleString("en-US")}`;
}

/** Deterministic one-line report summary in the user's method's own terms.
 *  Never an AI call — the framing must be exact numbers, and it must work
 *  for AI-opted-out users too. Null when no completed setup. */
export function methodReportSummary(
  ctx: MethodPageContext,
  totals: { totalSavedCents: number },
): string | null {
  if (!ctx.setupComplete || !ctx.method || !ctx.setup) return null;
  switch (ctx.method) {
    case "plan_ahead": {
      const d = ctx.setup.methodData;
      return `Your three-bucket plan: ${reportUsd(d.fixed_total_cents)} fixed bills, ${reportUsd(d.daytoday_budget_cents)} day-to-day, ${reportUsd(d.sinking_total_cents)} sinking funds each month.`;
    }
    case "zero_based": {
      const d = ctx.setup.zeroBasedData;
      return `Your zero-based plan assigns ${reportUsd(d.income_assigned_cents)} across ${d.category_count} categories every month.`;
    }
    case "fifty_thirty_twenty": {
      const d = ctx.setup.fiftyThirtyTwentyData;
      const income = ctx.setup.monthlyIncomeCents;
      return `Your targets: ${d.needs_target_pct}% needs, ${d.wants_target_pct}% wants, ${d.savings_target_pct}% savings${income ? ` of ${reportUsd(income)} monthly income` : ""}.`;
    }
    case "custom":
      return `You're budgeting on a custom plan set up with your coach (${ctx.setup.customData?.bucket_count ?? 0} buckets).`;
    case "pay_yourself_first": {
      const d = ctx.setup.payYourselfFirstData;
      const target = d.savings_target_cents;
      if (target > 0 && totals.totalSavedCents > 0) {
        return `Savings first: you set aside ${reportUsd(totals.totalSavedCents)} against your ${reportUsd(target)} monthly target.`;
      }
      return `Savings first: your target is ${reportUsd(target)} each month, then the rest is yours to spend.`;
    }
    case "envelope": {
      const d = ctx.setup.envelopeData;
      return `Your envelope plan funds ${reportUsd(d.funded_total_cents)} across ${d.envelope_count} envelopes each month — leftovers carry forward, overspending carries too.`;
    }
  }
}

/** Household net cents deliberately moved to savings/investing (kind='transfer',
 *  flow_role 'saving'/'investing') within [from, to). The canonical "money moved
 *  toward savings" signal — the OUTFLOW leg only (amount_cents > 0), matching
 *  lib/savings/rate + lib/wealth-building so the report can't drift from them.
 *  Returns { savingCents, investingCents }; zeros when the user has no such
 *  categories. */
async function householdEarmarkedTransfersCents(
  scope: HouseholdReadScope,
  from: string,
  to: string,
  env: AssembleDeps,
  ledger: D1Database,
): Promise<{ savingCents: number; investingCents: number }> {
  const scCat = householdScopeSql(scope, "user_id");
  const cats = await env.DB_CORE
    .prepare(
      `SELECT id, flow_role FROM categories
       WHERE ${scCat.whereClause} AND kind = 'transfer' AND flow_role IN ('saving','investing')`,
    )
    .bind(...scCat.binds)
    .all<{ id: string; flow_role: string }>();
  const rows = cats.results ?? [];
  if (rows.length === 0) return { savingCents: 0, investingCents: 0 };
  const roleById = new Map(rows.map((c) => [c.id, c.flow_role]));
  const scLed = householdScopeSql(scope, "user_id");
  const ph = rows.map(() => "?").join(",");
  const sums = await ledger
    .prepare(
      `SELECT category_id, SUM(amount_cents) AS net FROM transactions
       WHERE ${scLed.whereClause} AND date >= ? AND date < ? AND amount_cents > 0 AND category_id IN (${ph})
       GROUP BY category_id`,
    )
    .bind(...scLed.binds, from, to, ...rows.map((c) => c.id))
    .all<{ category_id: string; net: number }>();
  let savingCents = 0, investingCents = 0;
  for (const r of sums.results ?? []) {
    if (roleById.get(r.category_id) === "investing") investingCents += Math.max(0, r.net);
    else savingCents += Math.max(0, r.net);
  }
  return { savingCents, investingCents };
}

async function aiOneSentence(env: AssembleDeps, prompt: string, fallback: string, useAi = true): Promise<string> {
  // Activity gate: skip the model entirely for inactive users (the cron
  // passes useAi=false). They still get the report — with the deterministic
  // fallback copy — so we keep the touchpoint without paying inference for
  // someone who hasn't opened the app.
  if (!useAi) return fallback;
  try {
    // Budget-breaker wrap (2026-07-10) — falls back to the same deterministic
    // copy on exhaustion as on any other AI failure below.
    const out = await withAiBudget(
      env,
      "monthly_report",
      () => env.AI.run(MODEL, {
        messages:   [{ role: "user", content: prompt }],
        max_tokens: 80,
      }, aiRunGatewayOpts("monthly_report", 60 * 60 * 24)) as Promise<{ response?: unknown }>,
      () => ({ response: undefined }),
    );
    const text = aiResponseText(out).trim().replace(/^["']|["']$/g, "");
    return text || fallback;
  } catch {
    return fallback;
  }
}

export async function assembleMonthlyReport(
  userId: string,
  env:    AssembleDeps,
  /** When false, AI narrative lines fall back to deterministic copy with no
   *  model call. The cron passes the user's recent-activity flag here so we
   *  don't pay inference for inactive users. Defaults true for the on-demand
   *  / admin-regenerate path. */
  useAi:  boolean = true,
): Promise<MonthlyReport | null> {
  // AI opt-out (Privacy Policy §9) — narrative lines use deterministic copy.
  if (useAi) useAi = !(await isAiOptedOut(userId, env));

  const { from, to, key, label } = priorMonthRange();

  // The monthly report reflects the WHOLE household: spending and budgets
  // are aggregated across every member, and income includes each member's
  // declared monthly_income_cents. Members in a household receive the same
  // report; we still write a per-user copy to R2 so individual delivery
  // remains independent (one member unsubscribing doesn't kill the other's).
  const scope = await getHouseholdReadScope(userId, env as unknown as CompoundEnv);
  const txnSc = householdScopeSql(scope, "user_id");
  const { householdId } = await getHouseholdKey(userId, env as unknown as CompoundEnv);
  const budgetScope = sharedResourceWhere(householdId, userId);

  // ── Totals ─────────────────────────────────────────────────────────────
  // Household income = sum of every member's declared monthly_income_cents
  // (shared helper — same query the FI snapshot + share page use).
  const totalIncomeCents = await sumHouseholdDeclaredIncomeCents(
    scope.userIds,
    env as unknown as CompoundEnv,
  );

  // Household transfer+reward exclusion (canonical helper) — matches the
  // household report's spend sum; keeps both members' cashback out of saved.
  const xSc = await cashflowExclusionClauseForUsers(scope.userIds, env as unknown as CompoundEnv);

  // Ledger seam — whole-household report read via the primary user's store (one shard today).
  const ledger = ledgerForUser(userId, env);
  const spendRow = await ledger
    .prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
       FROM transactions
       WHERE ${txnSc.whereClause} AND date >= ? AND date < ? AND amount_cents > 0${xSc.sql}`,
    )
    .bind(...txnSc.binds, from, to, ...xSc.binds).first<{ total: number }>();
  const totalSpentCents = spendRow?.total ?? 0;

  // ── Saved ──────────────────────────────────────────────────────────────
  // "Saved" is money the household actually set aside this month, NOT the raw
  // income − spend residual (which floored to $0 for anyone whose spend exceeds
  // their declared take-home — e.g. a Pay-Yourself-First saver who moved money
  // to savings but still spent freely from the rest). We credit the SAME three
  // things the savings-rate analytics card credits, via the shared basis helper
  // (lib/savings-rate) so the report can never contradict that surface:
  //   1. deliberate savings/investing transfers seen in the ledger (earmarked),
  //   2. pre-tax paycheck buckets declared in settings — 401(k)/match/HSA — that
  //      never appear as transactions (lib/savings/pretax),
  //   3. residual post-tax cash surplus not already moved anywhere.
  // Method-agnostic: every budget method benefits (the naive residual was wrong
  // for all of them, most visibly PYF). Best-effort — any failure falls back to
  // the legacy residual so the report still sends.
  let totalSavedCents = Math.max(totalIncomeCents - totalSpentCents, 0);
  try {
    const earmarked = await householdEarmarkedTransfersCents(scope, from, to, env, ledger);
    const pretax = await loadHouseholdPretax(userId, env as unknown as CompoundEnv);
    // Cash surplus already INCLUDES the earmarked transfers (transfers are
    // excluded from spend), so net them out before crediting to avoid double
    // counting — mirrors grossSavingsBreakdown's cashSaved = surplus − earmarked.
    const earmarkedTotal = earmarked.savingCents + earmarked.investingCents;
    const cashSurplus = Math.max(0, totalIncomeCents - totalSpentCents);
    const basis = savingsRateBasis({
      takeHomeCents:    totalIncomeCents,
      cashSavedCents:   Math.max(0, cashSurplus - earmarkedTotal),
      four01kCents:     pretax.four01kCents,
      matchCents:       pretax.matchCents,
      hsaCents:         pretax.hsaCents,
      earmarkedSavedCents: earmarkedTotal,
    });
    totalSavedCents = Math.max(0, basis.savedCents);
  } catch { /* keep the legacy residual */ }

  // Forward-looking "safe to spend this month" for the month the report lands
  // in: declared monthly income minus detected recurring bills (fixed costs),
  // floored at 0. Reuses the same KV-cached recurring detection + shared
  // cadence math the subscriptions/bills pages use — no new scan. Best-effort:
  // any failure leaves it null and the report still sends. null when income
  // isn't known (can't estimate without it).
  // Method framing — resolved here (before safe-to-spend) because PYF
  // substitutes the method's own number below; also feeds the method summary
  // line at the end. Best-effort: a failure leaves the report unframed.
  let methodCtx: MethodPageContext | null = null;
  try {
    methodCtx = await getMethodPageContext(env as unknown as CompoundEnv, userId);
  } catch { /* report still generates without framing */ }
  const reportMethod = methodCtx ? framedMethod(methodCtx) : null;

  let safeToSpendCents: number | null = null;
  if (
    reportMethod === "pay_yourself_first" &&
    methodCtx?.setup &&
    methodCtx.setup.payYourselfFirstData.available_to_spend_cents > 0
  ) {
    // PYF substitution: the method's available-to-spend (income − savings
    // target) IS the safe-to-spend number — the generic income−bills
    // estimate would contradict every other PYF surface.
    safeToSpendCents = methodCtx.setup.payYourselfFirstData.available_to_spend_cents;
  } else if (totalIncomeCents > 0) {
    try {
      const bills = await getRecurringBillsForUser(userId, env as unknown as CompoundEnv);
      const monthlyBillsCents = bills
        .filter((b) => !b.stale)
        .reduce((s, b) => s + recurringMonthlyEquivalentCents(b), 0);
      safeToSpendCents = Math.max(0, totalIncomeCents - monthlyBillsCents);
    } catch {
      safeToSpendCents = null;
    }
  }

  // ── Top 3 categories vs budget ─────────────────────────────────────────
  const catSpend = await ledger
    .prepare(
      `SELECT category_id, SUM(amount_cents) AS spent
       FROM transactions
       WHERE ${txnSc.whereClause} AND date >= ? AND date < ? AND amount_cents > 0${xSc.sql}
       GROUP BY category_id ORDER BY spent DESC LIMIT 3`,
    )
    .bind(...txnSc.binds, from, to, ...xSc.binds).all<{ category_id: string | null; spent: number }>();
  const catIds = (catSpend.results ?? []).map((r) => r.category_id).filter((x): x is string => !!x);
  const meta = new Map<string, { name: string; amount: number }>();
  if (catIds.length > 0) {
    const ph = catIds.map(() => "?").join(",");
    const cats = await env.DB_CORE
      .prepare(`SELECT id, name FROM categories WHERE id IN (${ph})`)
      .bind(...catIds).all<{ id: string; name: string }>();
    // Budget rows are household-shared (migration 0010). Sum any rows that
    // either belong to this household OR are legacy solo rows owned by the
    // caller — handles the edge case where some rows haven't been backfilled.
    const budgets = await env.DB_CORE
      .prepare(`SELECT category_id, SUM(amount_cents) AS amount_cents
                FROM budgets WHERE ${budgetScope.sql} AND category_id IN (${ph})
                GROUP BY category_id`)
      .bind(...budgetScope.binds, ...catIds).all<{ category_id: string; amount_cents: number }>();
    const budgetByCat = new Map((budgets.results ?? []).map((b) => [b.category_id, b.amount_cents]));
    for (const c of cats.results ?? []) meta.set(c.id, { name: c.name, amount: budgetByCat.get(c.id) ?? 0 });
  }
  const topCategories = (catSpend.results ?? [])
    .filter((r): r is { category_id: string; spent: number } => !!r.category_id)
    .map((r) => {
      const m = meta.get(r.category_id);
      return {
        name:          m?.name ?? "Other",
        spentCents:    r.spent,
        budgetedCents: m?.amount ?? 0,
        deltaCents:    r.spent - (m?.amount ?? 0),
      };
    });

  // ── Biggest win of the month ───────────────────────────────────────────
  const winRow = await env.DB_CORE
    .prepare(
      `SELECT win_title, win_narrative FROM weekly_wins
       WHERE user_id = ? AND week_start >= ? AND week_start < ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(userId, from, to).first<{ win_title: string; win_narrative: string }>();
  const biggestWin = winRow ? { title: winRow.win_title, narrative: winRow.win_narrative } : null;

  // ── Goal progress ──────────────────────────────────────────────────────
  // Household-scoped: goals are a shared resource (same sharedResourceWhere as
  // the totals/top-categories above), so a partner's report shows the
  // household's goals, not zero. A bare `g.user_id = ?` here returned no goals
  // for a member who isn't the goal owner.
  const goalsRes = await env.DB_CORE
    .prepare(
      `SELECT g.name, g.current_amount_cents, g.target_amount_cents,
              g.account_id, g.starting_balance_cents,
              a.current_balance_cents AS account_balance_cents
       FROM goals g
       LEFT JOIN accounts a ON a.id = g.account_id
       WHERE ${budgetScope.sql.replace(/\buser_id\b/g, "g.user_id").replace(/\bhousehold_id\b/g, "g.household_id")}
         AND g.status = 'active' AND g.archived_at IS NULL
       ORDER BY g.created_at DESC LIMIT 5`,
    )
    .bind(...budgetScope.binds).all<{ name: string; current_amount_cents: number; target_amount_cents: number; account_id: string | null; starting_balance_cents: number | null; account_balance_cents: number | null }>();
  const goalProgress = (goalsRes.results ?? []).map((g) => {
    const currentCents = resolveGoalCurrentCents({
      accountId:            g.account_id,
      startingBalanceCents: g.starting_balance_cents,
      accountBalanceCents:  g.account_balance_cents,
      currentAmountCents:   g.current_amount_cents,
    });
    return {
      title:        g.name,
      currentCents,
      targetCents:  g.target_amount_cents,
      percent:      g.target_amount_cents > 0
        ? Math.min(Math.round((currentCents / g.target_amount_cents) * 100), 100)
        : 0,
    };
  });

  // ── Health score trend ─────────────────────────────────────────────────
  // Household-deduped via the shared resolver (lib/health-score-read — one
  // row per score week, report owner's row preferred on legacy divergent
  // weeks) so the report can never disagree with the dashboard/Progress.
  // 5 weeks ≈ the report month's trend window (was a MAX-per-week query here
  // before the resolver existed — same household semantics, unified tiebreak).
  const scoreRows = await getHouseholdScoreHistory(userId, env as unknown as CompoundEnv, 5);
  const healthScore     = scoreRows[0]?.score ?? null;
  const prevHealthScore = scoreRows[4]?.score ?? scoreRows.at(-1)?.score ?? null;

  // ── Coach insight (if any) ─────────────────────────────────────────────
  const noteRow = await env.DB_SESSIONS
    .prepare(
      `SELECT summary FROM session_notes
       WHERE client_id = ? AND summary IS NOT NULL
       ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(userId).first<{ summary: string | null }>();
  let coachInsight: string | null = noteRow?.summary ?? null;
  if (!coachInsight) {
    coachInsight = await aiOneSentence(
      env,
      `Write ONE neutral observation (one sentence, no markdown) about your spending, addressing the user directly in the second person ("you"/"your") — never the third person ("they"/"their"). Your top category last month was ${topCategories[0]?.name ?? "general spending"}. Describe what the numbers show — do NOT give advice, recommendations, or tell you what to do.`,
      `Your spending last month was concentrated in ${topCategories[0]?.name ?? "a few categories"}.`,
      useAi,
    );
  }

  // Classic users (no active method) are the only ones who budget per
  // transaction category via the `budgets` table, so they're the only ones for
  // whom "over/under budget" verdicts — and category-budget headline language —
  // are meaningful. For every budget METHOD the classic join is stale/irrelevant.
  const showBudgetComparison = reportMethod === null;

  // ── AI: headline + next-month preview ─────────────────────────────────
  // The headline must never invent per-category "budget" wins for a method user
  // (the 2026-07-01 "You Crushed Your Daycare Budget: $0 Saved" bug — PYF has no
  // category budgets, and the model was fed spend + a wrongly-$0 saved figure).
  // Method users get a savings/method frame; classic users keep the budget frame.
  const savedUsd = Math.round(totalSavedCents / 100);
  const methodFrame = reportMethod && reportMethod !== "custom"
    ? ` The reader budgets with the "${BUDGET_METHOD_INFO[reportMethod].name}" method, which does NOT use per-category budgets — do NOT say they beat, crushed, blew, or went over/under any category's "budget".`
    : "";
  const headline = await aiOneSentence(
    env,
    `Write ONE punchy email headline (under 90 chars, no preamble, no quotes) summarizing your month, addressing the user in the second person ("you"/"your") — never the third person ("they"/"their").${methodFrame} You had ${biggestWin ? `a win: ${biggestWin.title}.` : "no specific win."} Top spending category: ${topCategories[0]?.name ?? "n/a"}. Money saved this month: $${savedUsd}.`,
    savedUsd > 0 ? `${label} — you saved $${savedUsd.toLocaleString("en-US")}.` : `${label} — your month in numbers.`,
    useAi,
  );
  // Over-budget category list is only meaningful for classic users; a method
  // user's preview steers off savings, never a category-budget verdict.
  const overCats = showBudgetComparison
    ? (topCategories.filter((c) => c.deltaCents > 0).map((c) => c.name).join(", ") || "none")
    : "n/a";
  const nextMonthPreview = await aiOneSentence(
    env,
    showBudgetComparison
      ? `In ONE sentence (no markdown, no preamble), suggest one focus area for your next month, addressing the user in the second person ("you"/"your") — never the third person ("they"/"their"). Over-budget categories were: ${overCats}. Most recent win: ${biggestWin?.title ?? "none"}.`
      : `In ONE sentence (no markdown, no preamble), suggest one focus area for your next month, addressing the user in the second person ("you"/"your") — never the third person ("they"/"their"). Do NOT reference category budgets or over/under budget. Their top spending was ${topCategories[0]?.name ?? "general spending"} and they saved $${savedUsd} this month. Most recent win: ${biggestWin?.title ?? "none"}.`,
    `Aim to keep your top category 10% under last month — small wins compound.`,
    useAi,
  );

  return {
    month:            key,
    label,
    headline,
    totalIncomeCents,
    totalSpentCents,
    totalSavedCents,
    safeToSpendCents,
    topCategories,
    biggestWin,
    goalProgress,
    healthScore,
    prevHealthScore,
    coachInsight,
    nextMonthPreview,
    generatedAt:      new Date().toISOString(),
    method:        reportMethod,
    methodName:    reportMethod ? BUDGET_METHOD_INFO[reportMethod].name : null,
    methodSummary: methodCtx ? methodReportSummary(methodCtx, { totalSavedCents }) : null,
    showBudgetComparison,
  };
}

/** Build the R2 key for a report's JSON payload. */
export function reportKey(userId: string, monthKey: string): string {
  return `reports/${userId}/${monthKey}.json`;
}

/** Build the R2 key for a report's rendered PDF (sibling of the JSON). */
export function reportPdfKey(userId: string, monthKey: string): string {
  return `reports/${userId}/${monthKey}.pdf`;
}

/**
 * Render the monthly-report PDF via Browser Rendering and store it at
 * reportPdfKey, returning the bytes. Shared by the cron (eager render for
 * recently-active users) and the PDF route (lazy render-on-first-download for
 * everyone else). Browser Rendering is the most expensive per-op CF service
 * here — a full Chromium render — so we no longer pre-render for every active
 * user on the 1st; inactive users who never open the report cost nothing, and
 * a returning user triggers exactly one render on demand.
 *
 * Best-effort: returns null (no throw) when the Browser Rendering token is
 * unset or the render fails, so the JSON + email path is never blocked.
 */
export async function renderAndStoreReportPdf(
  env:       CompoundEnv,
  report:    MonthlyReport,
  firstName: string,
  userId:    string,
  monthKey:  string,
): Promise<Uint8Array | null> {
  const token = (env as unknown as { CLOUDFLARE_API_TOKEN?: string }).CLOUDFLARE_API_TOKEN;
  if (!token) return null; // optional — skip when unconfigured
  try {
    const { renderMonthlyReportPdfHtml } = await import("@/lib/pdf/templates");
    const { renderHtmlToPdf } = await import("@/lib/pdf/render");
    const html = renderMonthlyReportPdfHtml(report, firstName);
    const pdf = await renderHtmlToPdf(env, html, { format: "Letter" });
    await requirePrivateR2(env).put(reportPdfKey(userId, monthKey), pdf, {
      httpMetadata: { contentType: "application/pdf" },
    });
    return pdf;
  } catch (err) {
    // Best-effort by design (never throws — the JSON + email path must still
    // deliver), but a swallowed error here is undiagnosable in prod, so log
    // the real cause (status + detail on PdfRenderError) before returning
    // null. The caller's own pdf_render_failed log only says "it failed", not
    // why.
    log.error("pdf_render_error", {
      userId,
      monthKey,
      err,
      status: (err as { status?: number }).status,
    });
    return null;
  }
}

/**
 * List a user's stored monthly reports (newest first, up to `limit` months).
 *
 * Reads the `reports/{userId}/` R2 prefix, which holds both `{month}.json`
 * (the report payload) and `{month}.pdf` (the rendered PDF). We key the list
 * off the JSON objects and set `hasPdf` from the sibling `.pdf` presence so
 * the web page + the mobile list route share one implementation. Objects that
 * fail schema validation are skipped (never surface a corrupt row).
 */
export async function listMonthlyReports(
  userId: string,
  env:    R2SplitEnv,
  limit:  number = 12,
): Promise<MonthlyReportListItem[]> {
  // Private bucket first, merged with the legacy public-bucket location for
  // reports written before the 2026-07-01 segregation (LIFE-1).
  const objects = await r2ListPrivate(env, { prefix: `reports/${userId}/`, limit: limit * 2 + 8 });

  // Months that have a rendered PDF available.
  const pdfMonths = new Set<string>();
  for (const o of objects) {
    const m = o.key.match(/\/(\d{4}-\d{2})\.pdf$/);
    if (m) pdfMonths.add(m[1]!);
  }

  // JSON payloads, newest first.
  const jsonKeys = objects
    .map((o) => o.key)
    .filter((k) => k.endsWith(".json"))
    .sort((a, b) => b.localeCompare(a))
    .slice(0, limit);

  const settled = await Promise.all(
    jsonKeys.map(async (key) => {
      try {
        const r = await r2GetPrivate(env, key);
        if (!r) return null;
        const parsed = monthlyReportSchema.safeParse(await r.json());
        if (!parsed.success) return null;
        const d = parsed.data;
        return {
          month:            d.month,
          label:            d.label,
          headline:         d.headline,
          totalIncomeCents: d.totalIncomeCents,
          totalSpentCents:  d.totalSpentCents,
          totalSavedCents:  d.totalSavedCents,
          healthScore:      d.healthScore,
          hasPdf:           pdfMonths.has(d.month),
        } satisfies MonthlyReportListItem;
      } catch {
        return null;
      }
    }),
  );
  return settled.filter((x): x is MonthlyReportListItem => x !== null);
}
