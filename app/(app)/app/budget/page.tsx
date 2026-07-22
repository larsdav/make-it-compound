import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { withD1Retry } from "@/lib/db/session-db";
import { getCategoriesForScope, pickerCategories } from "@/lib/categories-cache";
import { getHouseholdReadScope, householdScopeSql, getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import { getCashflowExcludedCategoryIdsForUsers, budgetSpendExclusionClause, getRewardCategoryIdsForUsers } from "@/lib/categories/system";
import { loadSplitsInRange } from "@/lib/transactions/splits";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import BudgetMonthPicker from "./BudgetMonthPicker";
import BudgetEditor from "./BudgetEditor";
import ReadyToAssign from "@/components/app/ReadyToAssign";
import CategoryTargetsPanel, { type TargetItem } from "./CategoryTargetsPanel";
import { loadCategoryTargets, computeTargetProgress } from "@/lib/category-targets";
import { getRecurringForUser } from "@/lib/recurring";
import { getPlannedEvents } from "@/lib/forecast";
import { computeUpcomingReserved } from "@/lib/budget/upcoming-reserved";
import { computeMonthPace } from "@/lib/budget/month-pace";
import { dbGetPaySchedule, type PayScheduleRow } from "@/lib/mutations";
import PayPeriodCard from "./PayPeriodCard";
import HelpHint from "@/components/ui/HelpHint";
import ProactiveHint from "@/components/app/ProactiveHint";
import { getDismissedHints, HINT_KEYS } from "@/lib/hints";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";
import { dbListFixedBills, dbListSinkingFunds } from "@/lib/budget-methods/setup";
import { dbListFiftyThirtyTwentyCategories } from "@/lib/budget-methods/fifty-thirty-twenty/setup";
import ZeroBasedDashboard from "@/components/dashboard/zero-based/ZeroBasedDashboard";
import FiftyThirtyTwentyDashboard from "@/components/dashboard/fifty-thirty-twenty/FiftyThirtyTwentyDashboard";
import CustomDashboard from "@/components/dashboard/custom/CustomDashboard";
import PayYourselfFirstDashboard from "@/components/dashboard/pay-yourself-first/PayYourselfFirstDashboard";
import EnvelopeDashboard from "@/components/dashboard/envelope/EnvelopeDashboard";
import PlanAheadBucketBand from "@/components/budget/plan-ahead/PlanAheadBucketBand";
import BudgetTargetsSection from "@/components/budget/targets/BudgetTargetsSection";
import CategoryLinksCard, { type CategoryLinkRow } from "@/components/budget/targets/CategoryLinksCard";
import { dbListCategoryLinks } from "@/lib/budget-methods/category-links";
import { listAssignableBuckets } from "@/lib/budget-methods/mapping";
import { BUDGET_METHOD_INFO } from "@/lib/budget-methods/types";
import CollapsibleSection from "@/components/ui/CollapsibleSection";

export const metadata: Metadata = {
  title: "Budget",
  robots: { index: false, follow: false },
};

export default async function BudgetPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; cover?: string }>;
}) {
  const { month, cover } = await searchParams;
  const now = new Date();
  const activeMonth = month ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const [year, mon] = activeMonth.split("-").map(Number) as [number, number];
  const monthStart  = `${year}-${String(mon).padStart(2, "0")}-01`;
  const monthEnd    = new Date(year, mon, 0).toISOString().split("T")[0]!;
  const displayMonth = new Date(year, mon - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });

  // Last month for comparison
  const prevDate       = new Date(year, mon - 2, 1);
  const prevMonthStart = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, "0")}-01`;
  const prevMonthEnd   = new Date(prevDate.getFullYear(), prevDate.getMonth() + 1, 0).toISOString().split("T")[0]!;

  const user = await getRequestUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();

  {
    const { track } = await import("@/lib/analytics/track");
    track(env, "budget_viewed", { userId: user.id });
  }

  // Method framing (specs/budget-methods.md §Method-aware surfaces): the
  // budget page renders in the viewer's method's terms. Resolved BEFORE the
  // envelope queries because Pay Yourself First replaces the envelope UI
  // entirely — the method has no transaction categories, and showing a
  // category-envelope grid to a PYF user contradicts the method's character.
  const methodCtx = await getMethodPageContext(env, user.id);
  const method = framedMethod(methodCtx);

  // Inline target editing lives in the method dashboards themselves
  // (2026-06-12) — owner-only (Gap 2: partners are read-plus-categorize; the
  // API enforces `owner_only` regardless). Custom stays read-only via
  // CustomDashboard (coach-managed structure).
  const canEditTargets = !!methodCtx.setup && methodCtx.setupComplete && !methodCtx.isPartnerView;

  if (method === "pay_yourself_first") {
    return (
      <PageShell width="standard" className="space-y-6">
        <PageHeader
          eyebrow={
            <>
              Budget
              <HelpHint label="How Pay Yourself First Works" side="bottom">
                Your method doesn&apos;t use category envelopes — savings come out first,
                and everything else is yours to spend. The one number that matters is
                <em> available to spend</em> below. Want more detail someday? You can
                switch methods in Settings.
              </HelpHint>
            </>
          }
          title="Pay Yourself First"
        />
        {methodCtx.isPartnerView && (
          <p className="text-sm text-gray-500 dark:text-ink-50/65">
            You&apos;re viewing {methodCtx.ownerName ?? "your household owner"}&apos;s budget.
          </p>
        )}
        {/* Savings-target editing is inline in the dashboard's savings
            block; the income card below covers the other number. */}
        <PayYourselfFirstDashboard canEdit={canEditTargets} />
        <BudgetTargetsSection ctx={methodCtx} />
      </PageShell>
    );
  }

  type RawBudget = { id: string; user_id: string; amount_cents: number; category_id: string; rollover: number; rollover_cents: number };
  type SpendRow = { category_id: string | null; amount_cents: number };

  // Budgets are household-shared (migration 0010). Transactions are
  // user-scoped so household spending sums across members but each
  // person's transactions are still attributable. The four scope/category
  // lookups are independent (and mostly KV/React.cache hits) — one round.
  const [scope, { householdId }] = await Promise.all([
    getHouseholdReadScope(user.id, env),
    getHouseholdKey(user.id, env),
  ]);
  const [transferIds, rewardIds] = await Promise.all([
    getCashflowExcludedCategoryIdsForUsers(scope.userIds, env),
    getRewardCategoryIdsForUsers(scope.userIds, env),
  ]);
  const tSc      = householdScopeSql(scope, "user_id");
  const pSc      = householdScopeSql(scope, "user_id");
  const budgetScope = sharedResourceWhere(householdId, user.id);

  // Previous-month budget rows (needed to compute rollover credits for
  // any current-month rows with rollover=1). Same scope helper so a
  // household's previous-month budget is visible to all members.
  const prevBudgetScope = sharedResourceWhere(householdId, user.id);

  // Budget-spend exclusion: keep account-to-account transfers out of every
  // spending aggregate so a $5k savings move doesn't show up as a $5k red
  // bar against your Other budget, and drop user-flagged one-offs
  // (excluded_from_rate = 1) so an emergency-fund spend doesn't blow up its
  // category envelope. Threshold alerts + GET /api/budget use the same
  // clause — the three must never diverge.
  const xSc = budgetSpendExclusionClause(transferIds);
  // Card rewards / statement credits: not real income — exclude from the
  // income aggregation below. They never count as spending either, so
  // they're effectively invisible to the budget (net worth handles them
  // via account balance).
  const rewardIdSet = new Set(rewardIds);

  // Category links (migration 0098) — mapping-table methods only. The method
  // is already resolved, so these join the main fan-out below instead of a
  // second serialized round-trip after it.
  const linkMethod =
    method === "zero_based" || method === "fifty_thirty_twenty" ||
    method === "custom" || method === "envelope"
      ? method
      : null;

  // Categories from KV cache. Budgets + spend stay in D1 (per-month data).
  // The two un-caught DB_CORE budget queries get withD1Retry so a transient
  // D1 blip retries instead of failing the render (pre-emptive, from the
  // 2026-07-22 /app/transactions incident); the ledger spend queries are
  // covered already — ledgerForUser() returns a retryingBinding.
  const [rawBudgetsRes, spendRowsRes, allCategories, prevSpendRowsRes, prevBudgetsRes, links, linkBuckets, splitRowsCurr, splitRowsPrev] = await Promise.all([
    withD1Retry(() => env.DB_CORE
      .prepare(
        `SELECT id, user_id, amount_cents, category_id, rollover, rollover_cents
         FROM budgets WHERE ${budgetScope.sql} AND month = ?`,
      )
      .bind(...budgetScope.binds, monthStart)
      .all<RawBudget>()),
    ledgerForUser(user.id, env)
      .prepare(
        `SELECT category_id, amount_cents FROM transactions
         WHERE ${tSc.whereClause} AND date >= ? AND date <= ?${xSc.sql}`,
      )
      .bind(...tSc.binds, monthStart, monthEnd, ...xSc.binds)
      .all<SpendRow>(),
    getCategoriesForScope(scope.userIds, env),
    ledgerForUser(user.id, env)
      .prepare(
        // No amount_cents > 0 filter — refunds (negative rows in expense
        // categories) need to come back so the JS aggregation can net
        // them against the original purchase.
        `SELECT category_id, amount_cents FROM transactions
         WHERE ${pSc.whereClause} AND date >= ? AND date <= ?${xSc.sql}`,
      )
      .bind(...pSc.binds, prevMonthStart, prevMonthEnd, ...xSc.binds)
      .all<SpendRow>(),
    withD1Retry(() => env.DB_CORE
      .prepare(
        `SELECT category_id, amount_cents, rollover
         FROM budgets WHERE ${prevBudgetScope.sql} AND month = ?`,
      )
      .bind(...prevBudgetScope.binds, prevMonthStart)
      .all<{ category_id: string; amount_cents: number; rollover: number }>()),
    // Category-links manager card data — partners may manage (the links are
    // categorization config, read-plus-categorize — rows persist under the
    // owner server-side). Empty for non-mapping methods.
    linkMethod
      ? dbListCategoryLinks(env.DB_CORE, methodCtx.budgetOwnerId, linkMethod).catch(() => [])
      : Promise.resolve([]),
    linkMethod
      ? listAssignableBuckets(env, methodCtx.budgetOwnerId, linkMethod).catch(() => [])
      : Promise.resolve([] as { id: string; name: string }[]),
    // Split shares (current + previous month): a split parent's category_id is
    // NULLed and its per-category amounts live in transaction_splits, so the
    // direct spend sums above miss them. Load once here — the previous-month
    // shares feed BOTH the rollover snapshot below AND the displayed prev-month
    // spend. One-off parents are dropped so their shares don't count against
    // envelopes, matching the direct-row exclusion.
    loadSplitsInRange(env, scope.userIds, monthStart, monthEnd, { excludeOneOffs: true }),
    loadSplitsInRange(env, scope.userIds, prevMonthStart, prevMonthEnd, { excludeOneOffs: true }),
  ]);

  // Full list (archived included) — resolution of existing budget rows.
  // Pickers (add-to-budget, targets) offer activeCats only.
  const catById = new Map(allCategories.map((c) => [c.id, c]));
  const activeCats = pickerCategories(allCategories);

  let categoryLinkRows: CategoryLinkRow[] = [];
  if (linkMethod) {
    const activeIds = new Set(activeCats.map((c) => c.id));
    const bucketById = new Map(linkBuckets.map((b) => [b.id, b.name]));
    categoryLinkRows = links.map((l) => {
      const cat = catById.get(l.categoryId);
      return {
        categoryId:       l.categoryId,
        categoryName:     cat?.name ?? "Unknown category",
        categoryIcon:     cat?.icon ?? null,
        categoryArchived: !activeIds.has(l.categoryId),
        targetId:         l.targetId,
        targetName:       bucketById.get(l.targetId) ?? null,
      };
    }).sort((a, b) => a.categoryName.localeCompare(b.categoryName, undefined, { sensitivity: "base" }));
  }

  // Rollover credit: for each category where the user had a budget last
  // month AND that budget had rollover=1, carry forward the leftover
  // (budget - actual spend, floored at 0). Overspending NEVER carries
  // forward as a debt — that punishes the user for a one-off splurge.
  //
  // Snapshot semantics: the leftover is computed once (on first view of
  // the new month) and persisted into `budgets.rollover_cents` for the
  // CURRENT month's row. Subsequent renders read the persisted value, so
  // editing last-month's budget on May 5 doesn't retroactively change
  // May's rollover credit. If the current-month row is missing the
  // rollover_cents column will be backfilled the first time the user
  // creates that category's budget for this month.
  const prevSpendByCatLocal: Record<string, number> = {};
  for (const row of prevSpendRowsRes.results ?? []) {
    if (row.category_id) {
      prevSpendByCatLocal[row.category_id] = (prevSpendByCatLocal[row.category_id] ?? 0) + row.amount_cents;
    }
  }
  // Fold previous-month split shares in too (transfer- and income-excluded,
  // matching the displayed prevSpendByCat below) so the rollover leftover nets
  // the same spend the user actually saw. Without this, a category whose
  // prior-month spend came via splits under-counts `spent`, over-states
  // `leftover`, and the inflated carry is PERSISTED into budgets.rollover_cents.
  for (const row of splitRowsPrev) {
    if (!row.category_id) continue;
    if (transferIds.includes(row.category_id)) continue;
    if (catById.get(row.category_id)?.is_income) continue;
    prevSpendByCatLocal[row.category_id] = (prevSpendByCatLocal[row.category_id] ?? 0) + row.amount_cents;
  }
  const rolloverCredit: Record<string, number> = {};
  // First — prefer persisted snapshots on the current-month budget rows.
  // These were locked on first render of the current month and shouldn't
  // be recomputed even if last month's budget gets edited later.
  for (const cb of rawBudgetsRes.results ?? []) {
    if (cb.rollover_cents > 0) rolloverCredit[cb.category_id] = cb.rollover_cents;
  }
  // Backfill: for any rollover=1 prev-month budget that has no snapshot
  // on the current row yet, compute + persist now. We only write when
  // we're viewing the actual current month (not a historical look-back)
  // so historical views don't accidentally create rows.
  type WriteStmt = ReturnType<typeof env.DB_CORE.prepare>;
  const writes: WriteStmt[] = [];
  const realNow = new Date();
  const realMonthStart = `${realNow.getFullYear()}-${String(realNow.getMonth() + 1).padStart(2, "0")}-01`;
  const viewingCurrentMonth = monthStart === realMonthStart;
  const currBudgetByCat = new Map(
    (rawBudgetsRes.results ?? []).map((b) => [b.category_id, b]),
  );
  for (const pb of prevBudgetsRes.results ?? []) {
    if (pb.rollover !== 1) continue;
    if (rolloverCredit[pb.category_id] !== undefined) continue;
    const spent = prevSpendByCatLocal[pb.category_id] ?? 0;
    const leftover = pb.amount_cents - spent;
    if (leftover <= 0) continue;
    rolloverCredit[pb.category_id] = leftover;
    const curr = currBudgetByCat.get(pb.category_id);
    if (viewingCurrentMonth && curr) {
      writes.push(
        env.DB_CORE
          .prepare(
            `UPDATE budgets
               SET rollover_cents = ?,
                   updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE id = ? AND rollover_cents = 0`,
          )
          .bind(leftover, curr.id),
      );
    }
  }
  if (writes.length > 0) {
    // Fire-and-forget: snapshotting is a write-amplification optimization
    // that improves the next render but isn't load-bearing for this one.
    try { await env.DB_CORE.batch(writes); } catch { /* best-effort */ }
  }

  // Budgets are household-shared: every member sees + edits the same
  // rows. (Pre-migration solo users keep their own rows by virtue of
  // household_id IS NULL in sharedResourceWhere.)
  const budgets = (rawBudgetsRes.results ?? []).map((b) => ({
    id: b.id,
    amount_cents: b.amount_cents,
    category_id: b.category_id,
    rollover: b.rollover === 1,
    rollover_cents: rolloverCredit[b.category_id] ?? 0,
    categories: catById.get(b.category_id) ?? null,
  }));
  const spendRows = spendRowsRes.results ?? [];
  const prevSpendRows = prevSpendRowsRes.results ?? [];

  // Split shares were loaded once in the fan-out above (splitRowsCurr /
  // splitRowsPrev). The previous-month shares are already folded into the
  // rollover snapshot; the current-month shares fold into spendByCat below so
  // they show up instead of vanishing under the nulled parent row.
  //
  // The targets, dismissed-hints, and (live month) upcoming-reserved reads
  // below are independent of each other — issue them all here and await at
  // their use sites, so the page pays one round of latency instead of
  // serialized stages.
  const targetsPromise = loadCategoryTargets(env.DB_CORE, budgetScope.sql, budgetScope.binds);
  const dismissedHintsPromise = getDismissedHints(user.id, env);
  const upcomingPromise = viewingCurrentMonth
    ? Promise.all([
        getRecurringForUser(user.id, env),
        getPlannedEvents(user.id, env, scope, monthEnd),
        dbGetPaySchedule(env.DB_CORE, user.id),
      ])
    : null;

  // Refunds: a return appears as a NEGATIVE row in an expense category
  // (e.g. -$50 in Shopping). Letting it reduce the category total nets
  // the original purchase correctly. Floor at 0 so a category with more
  // refunds than spend doesn't display as a negative bar.
  const spendByCat: Record<string, number> = {};
  for (const row of spendRows) {
    if (!row.category_id) continue;
    const cat = catById.get(row.category_id);
    if (cat?.is_income) continue;  // income rows handled below
    spendByCat[row.category_id] = (spendByCat[row.category_id] ?? 0) + row.amount_cents;
  }
  for (const row of splitRowsCurr) {
    if (!row.category_id) continue;
    if (transferIds.includes(row.category_id)) continue;
    const cat = catById.get(row.category_id);
    if (cat?.is_income) continue;
    spendByCat[row.category_id] = (spendByCat[row.category_id] ?? 0) + row.amount_cents;
  }
  for (const k of Object.keys(spendByCat)) {
    if (spendByCat[k]! < 0) spendByCat[k] = 0;
  }

  // Last month's spend per category — same net-refund treatment.
  const prevSpendByCat: Record<string, number> = {};
  for (const row of prevSpendRows) {
    if (!row.category_id) continue;
    const cat = catById.get(row.category_id);
    if (cat?.is_income) continue;
    prevSpendByCat[row.category_id] = (prevSpendByCat[row.category_id] ?? 0) + row.amount_cents;
  }
  for (const row of splitRowsPrev) {
    if (!row.category_id) continue;
    if (transferIds.includes(row.category_id)) continue;
    const cat = catById.get(row.category_id);
    if (cat?.is_income) continue;
    prevSpendByCat[row.category_id] = (prevSpendByCat[row.category_id] ?? 0) + row.amount_cents;
  }
  for (const k of Object.keys(prevSpendByCat)) {
    if (prevSpendByCat[k]! < 0) prevSpendByCat[k] = 0;
  }

  const expenseBudgets = budgets.filter((b) => !b.categories?.is_income);
  const incomeBudgets  = budgets.filter((b) => b.categories?.is_income);

  // Income: only count rows whose category is_income. Use the raw signed
  // amount (income is negative in our sign convention) — negate to get a
  // positive display value. This intentionally lets a "refunded income"
  // reduce the income total.
  const incomeByCat: Record<string, number> = {};
  for (const row of spendRows) {
    if (!row.category_id) continue;
    if (rewardIdSet.has(row.category_id)) continue;
    const cat = catById.get(row.category_id);
    if (!cat?.is_income) continue;
    incomeByCat[row.category_id] = (incomeByCat[row.category_id] ?? 0) + (-row.amount_cents);
  }
  for (const k of Object.keys(incomeByCat)) {
    if (incomeByCat[k]! < 0) incomeByCat[k] = 0;
  }

  // totalBudgeted includes carried-over credit so the user sees their
  // actual available envelope. totalSpent unchanged — the spent-vs-budgeted
  // recap (incl. remaining) is rendered as one progress bar in BudgetEditor.
  const totalBudgeted = expenseBudgets.reduce(
    (s, b) => s + b.amount_cents + b.rollover_cents,
    0,
  );
  const totalSpent    = expenseBudgets.reduce((s, b) => s + (spendByCat[b.category_id] ?? 0), 0);

  // Month-pace framing for the overall remaining bar (live month only —
  // pace is meaningless for a month that already ended). Same arithmetic as
  // the dashboard hero's meter (lib/budget/month-pace.ts) so the two
  // surfaces can't disagree; totalBudgeted here includes rollover, matching
  // the envelope contract the bar already displays.
  const monthPace = viewingCurrentMonth
    ? computeMonthPace({
        spentCents:  totalSpent,
        planCents:   totalBudgeted,
        planNoun:    "budgeted",
        daysElapsed: realNow.getDate(),
        daysInMonth: new Date(realNow.getFullYear(), realNow.getMonth() + 1, 0).getDate(),
      })
    : null;
  const totalIncome   = Object.values(incomeByCat).reduce((s, v) => s + v, 0);

  // Expected income = the sum of the user's income-category budgets (the
  // "$X expected" they enter in the editor's Income section). Budget against
  // that on day 1 instead of waiting for the paycheck transaction to land,
  // but never below what already arrived (a paycheck that beat the estimate
  // still counts). Live month only — historical views budget against actuals.
  // `viewingCurrentMonth` is computed above for the rollover snapshot path.
  const totalIncomeBudgeted = incomeBudgets.reduce((s, b) => s + b.amount_cents, 0);
  const budgetableIncome = viewingCurrentMonth
    ? Math.max(totalIncome, totalIncomeBudgeted)
    : totalIncome;

  // Upcoming committed money still due this month (Spec 4) — recurring bills
  // not yet charged + planned expense events dated from today to month-end.
  // Surfaced as an informational line under Ready-to-Assign (never reduces the
  // give-every-dollar figure — see lib/budget/upcoming-reserved). Live month
  // only; historical months have no "upcoming".
  let upcomingReserved = { totalCents: 0, billsCents: 0, plannedCents: 0, labels: [] as string[] };
  let paySchedule: PayScheduleRow | null = null;
  const todayIso = realNow.toISOString().slice(0, 10);
  if (upcomingPromise) {
    const [bills, planned, sched] = await upcomingPromise;
    paySchedule = sched;
    upcomingReserved = computeUpcomingReserved({
      bills: bills.map((b) => ({ typicalCents: b.typicalCents, merchant: b.merchant })),
      plannedEvents: planned.map((p) => ({ kind: p.kind, amountCents: p.amountCents, occursOn: p.occursOn })),
      fromIso: todayIso,
      toIso: monthEnd,
    });
  }

  const months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const label = d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
    return { value, label };
  });

  // Fire the rollover-carried hint the first time the user views a month
  // where at least one rollover budget actually carried a credit forward.
  // `viewingCurrentMonth` is already defined above for the snapshot-write
  // path — reuse it so historical-month views don't show the hint.
  const carriedCount = Object.values(rolloverCredit).filter((c) => c > 0).length;

  // Sinking-fund targets (migration 0059). "Saved so far" = the category's
  // rollover carry — the existing mechanism for accumulating irregular-expense
  // funds. Suggested monthly is computed server-side and passed to the panel.
  const targets = await targetsPromise;
  const currentBudgetByCat = new Map(expenseBudgets.map((b) => [b.category_id, b.amount_cents]));
  const targetCatIds = new Set(targets.map((t) => t.categoryId));
  const targetItems: TargetItem[] = targets
    .map((t): TargetItem | null => {
      const cat = catById.get(t.categoryId);
      if (!cat) return null;
      const saved = rolloverCredit[t.categoryId] ?? 0;
      return {
        categoryId: t.categoryId,
        name: cat.name,
        icon: cat.icon,
        color: cat.color,
        targetCents: t.targetCents,
        targetDate: t.targetDate,
        note: t.note,
        currentBudgetCents: currentBudgetByCat.get(t.categoryId) ?? 0,
        progress: computeTargetProgress(t.targetCents, saved, t.targetDate, now),
      };
    })
    .filter((x): x is TargetItem => x !== null);
  const availableTargetCategories = activeCats
    .filter((c) => !c.is_income && !targetCatIds.has(c.id))
    .map((c) => ({ id: c.id, name: c.name, icon: c.icon }));

  const dismissedHints = await dismissedHintsPromise;
  const showRolloverHint =
    viewingCurrentMonth &&
    carriedCount > 0 &&
    !dismissedHints.has(HINT_KEYS.rolloverCarried);

  // Mapping-table methods (own bucket tables + mapping tables, independent of
  // `categories`/`budgets`) get the classic tools demoted when unused — see
  // the comment at the render site.
  const MAPPING_TABLE_METHODS: readonly string[] = ["zero_based", "fifty_thirty_twenty", "custom", "envelope"];
  const collapseClassicTools = method !== null && MAPPING_TABLE_METHODS.includes(method) && expenseBudgets.length === 0;

  // ── "Plan" panel (UI consolidation) ────────────────────────────────────
  // PayPeriodCard, the income surface (BudgetTargetsSection), and
  // Ready-to-assign are the three "always-present planning" cards — none of
  // them are the method dashboard or the classic editor, they're all just
  // framing this month's numbers. Bundled into one collapsible panel (open
  // by default) instead of three stacked full-width cards. Math/behavior
  // for each is untouched; this only changes where they render.
  const showPayPeriod = viewingCurrentMonth;
  // Mirrors BudgetTargetsSection's own render condition for the editable
  // IncomeSection card (excludes the partner/custom read-only branches,
  // which render inline notices instead — see fix for the income-card
  // duplication in BudgetEditor below).
  const showsPrimaryIncomeCard =
    !!methodCtx.method && methodCtx.setupComplete && !!methodCtx.setup &&
    !methodCtx.isPartnerView && methodCtx.method !== "custom";
  const showIncomeSurface = !!methodCtx.method && methodCtx.setupComplete && !!methodCtx.setup;
  const showReadyToAssign = budgetableIncome > 0 || totalBudgeted > 0;
  const showPlanPanel = showPayPeriod || showIncomeSurface || showReadyToAssign;

  const classicTools = (
    <>
      {/* The spent-vs-budgeted recap (Budgeted/Spent/Remaining) lives as one
          progress bar inside BudgetEditor so the numbers can't disagree. */}
      <BudgetEditor
        budgets={expenseBudgets}
        incomeBudgets={incomeBudgets}
        allCategories={activeCats}
        spendByCat={spendByCat}
        prevSpendByCat={prevSpendByCat}
        incomeByCat={incomeByCat}
        totalBudgeted={totalBudgeted}
        totalSpent={totalSpent}
        pace={monthPace}
        month={activeMonth}
        monthStart={monthStart}
        coverCategoryId={cover}
        // The Plan panel above already shows the editable "monthly income"
        // card (IncomeSection) when one applies — demote this editor's own
        // per-category income breakdown to a compact, collapsed-by-default
        // subsection so the two don't read as two competing "Income" cards.
        // Nothing about the income editing itself changes.
        compactIncomeCard={showsPrimaryIncomeCard}
      />

      {/* Sinking funds — per-category savings targets with a suggested monthly
          set-aside. Progress tracks the rollover carry. Editor above is left
          untouched; this is its own section. */}
      <CategoryTargetsPanel items={targetItems} availableCategories={availableTargetCategories} />
    </>
  );

  return (
    <PageShell width="standard" className="space-y-6">
      <PageHeader
        eyebrow={
          <>
            Budget
            <HelpHint label="How Budgets Work" side="bottom" learnMoreHref="/help/rollover-budgets">
              Each category gets a monthly limit. Spending counts toward it automatically as
              transactions land. Toggle <em>rollover</em> on a row to carry any unspent
              balance forward to next month — useful for irregular categories like car
              maintenance or holiday gifts.
            </HelpHint>
          </>
        }
        title={displayMonth}
        action={<BudgetMonthPicker months={months} activeMonth={activeMonth} />}
      />

      {/* First-time rollover-carried hint. Confirms the carried credit is
          working as intended the first time the user sees a +$X carried
          badge on a budget row. */}
      {showRolloverHint && (
        <ProactiveHint
          hintKey={HINT_KEYS.rolloverCarried}
          tone="celebrate"
          title={`${carriedCount === 1 ? "A budget" : `${carriedCount} budgets`} just carried unspent money forward`}
          learnMoreHref="/help/rollover-budgets"
        >
          You turned on rollover for {carriedCount === 1 ? "a category" : "these categories"}, and last
          month&apos;s leftover became this month&apos;s bonus — added on top of the normal limit.
          You&apos;ll see it as a <strong>+$X carried</strong> badge on each affected row. Great for
          irregular spending like car maintenance or gifts.
        </ProactiveHint>
      )}

      {/* Method framing (completed setups only). Zero-based / 50/30/20 /
          custom render their method view above the envelope tools — the
          summary endpoints these components fetch are the same ones the
          dashboard uses (idempotent lazy AI mapping included). Plan-ahead
          gets its three-bucket plan band; the classic envelope grid below
          IS that method's day-to-day surface. Envelope math is untouched —
          lib/budget/threshold-alerts.ts mirrors it.

          Target editing is INLINE here (2026-06-12; /app/settings/budget
          redirects to this page): canEdit puts per-line edit/delete + an
          add affordance directly on each method's rows — owner-only, and
          only on this page (the home-dashboard renders stay read-only). */}
      {method === "zero_based" && <ZeroBasedDashboard canEdit={canEditTargets} />}
      {method === "fifty_thirty_twenty" && (
        <FiftyThirtyTwentyDashboard
          canEdit={canEditTargets}
          initialPercentages={
            canEditTargets && methodCtx.setup
              ? {
                  needs:   methodCtx.setup.fiftyThirtyTwentyData.needs_target_pct,
                  wants:   methodCtx.setup.fiftyThirtyTwentyData.wants_target_pct,
                  savings: methodCtx.setup.fiftyThirtyTwentyData.savings_target_pct,
                }
              : undefined
          }
          initialCategories={
            canEditTargets
              ? (await dbListFiftyThirtyTwentyCategories(env.DB_CORE, methodCtx.budgetOwnerId)).map((c) => ({
                  id:        c.id,
                  bucket:    c.bucket,
                  name:      c.name,
                  sortOrder: c.sortOrder,
                }))
              : undefined
          }
        />
      )}
      {method === "custom" && <CustomDashboard />}
      {method === "envelope" && <EnvelopeDashboard canEdit={canEditTargets} />}
      {method === "plan_ahead" && methodCtx.setup && (
        <PlanAheadBucketBand
          data={methodCtx.setup.methodData}
          monthlyIncomeCents={methodCtx.setup.monthlyIncomeCents}
          canEdit={canEditTargets}
          initialBills={
            canEditTargets
              ? (await dbListFixedBills(env.DB_CORE, methodCtx.budgetOwnerId)).map((b) => ({
                  id:           b.id,
                  merchantName: b.merchantName,
                  amountCents:  b.amountCents,
                  dueDay:       b.dueDay,
                }))
              : undefined
          }
          initialFunds={
            canEditTargets
              ? (await dbListSinkingFunds(env.DB_CORE, methodCtx.budgetOwnerId)).map((f) => ({
                  id:                       f.id,
                  name:                     f.name,
                  monthlyContributionCents: f.monthlyContributionCents,
                  annualTargetCents:        f.annualTargetCents,
                  savedToDateCents:         f.savedToDateCents,
                }))
              : undefined
          }
        />
      )}

      {/* "Plan" panel (fix for the 10-stacked-cards audit finding): the
          pay-period overlay, the editable monthly-income card (partner/
          custom read-only notices included), and Ready-to-assign — bundled
          into one collapsible panel, open by default, instead of three
          separate full-width cards. Method targets are edited inline on the
          dashboards above; the income card broadcasts targets-refresh events
          so they reconcile after a save. */}
      {showPlanPanel && (
        <CollapsibleSection
          title="Plan"
          defaultOpen
          bodyClassName="px-0 pb-5 pt-1 space-y-4 border-t border-stone-100 dark:border-white/8 [&>*]:mx-5"
        >
            {/* Pay-period overlay (Spec 3, Tier A) — live month only. */}
            {showPayPeriod && (
              <PayPeriodCard
                initialSchedule={paySchedule}
                monthlyExpectedCents={budgetableIncome}
                todayIso={todayIso}
              />
            )}

            <BudgetTargetsSection ctx={methodCtx} />

            {/* Ready-to-assign — the "give every dollar a job" reframe. The
                single canonical summary surface: it's the action, not the
                recap. Only renders once there's income or a budget for the
                month. */}
            <ReadyToAssign
              incomeCents={budgetableIncome}
              receivedCents={totalIncome}
              budgetedCents={totalBudgeted}
              upcomingCents={upcomingReserved.totalCents}
              upcomingLabels={upcomingReserved.labels}
              // "Give every dollar a job" is zero-based vocabulary — pages
              // framed for another method get neutral copy under their
              // method section.
              methodTone={method === null || method === "zero_based" ? "zero_based" : "neutral"}
            />
        </CollapsibleSection>
      )}

      {/* Category-links manager (migration 0098): the "one dropdown" rules —
          which ledger category auto-assigns which bucket. */}
      {linkMethod && (
        <CategoryLinksCard
          method={linkMethod}
          methodLabel={BUDGET_METHOD_INFO[linkMethod].name}
          links={categoryLinkRows}
          categories={activeCats.map((c) => ({ id: c.id, name: c.name, icon: c.icon }))}
          buckets={linkBuckets}
        />
      )}

      {/* Classic category tools. For a COMPLETED mapping-table method
          (zero-based / 50/30/20 / custom / envelope) the method section above
          IS the budget — its buckets live in the method tables and never seed
          `categories`/`budgets`, so when the user has no classic budget rows
          this month an open empty grid reads as unfinished setup and appears
          to contradict the method view (2026-06-12). Demote it behind a
          disclosure instead; users who deliberately run both layers (any
          classic row this month) keep both expanded. Plan-ahead is exempt —
          this grid IS that method's day-to-day surface. */}
      {collapseClassicTools ? (
        // A ?cover= deep link targets the classic editor — arrive expanded.
        <CollapsibleSection
          title={
            <span>
              <span className="block text-sm font-bold text-brand-black dark:text-ink-50">
                Category budgets, sinking funds &amp; more (optional)
              </span>
              <span className="block text-xs font-normal text-gray-500 dark:text-ink-50/65 mt-0.5">
                Your method already tracks spending above. Open this to ALSO set classic
                per-category monthly limits with rollover, plus sinking funds for irregular
                costs — extra layers, not required.
              </span>
            </span>
          }
          defaultOpen={!!cover}
          bodyClassName="px-0 pb-5 pt-1 space-y-6 border-t border-stone-100 dark:border-white/8 [&>*]:mx-5"
        >
            {classicTools}
        </CollapsibleSection>
      ) : (
        classicTools
      )}
    </PageShell>
  );
}
