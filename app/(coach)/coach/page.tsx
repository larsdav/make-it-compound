import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { listConnectedCustomers } from "@/lib/coach/access";
import { getCoachSubscriptionState } from "@/lib/coach/billing";
import { getClientLimitState } from "@/lib/coach/limits";
import { getCashflowExcludedCategoryIdsForUsers, transferExclusionClause } from "@/lib/categories/system";
import { getHouseholdMembersForUsers } from "@/lib/household";
import { buildClientBudgetSummaries } from "@/lib/budget-methods/coach-summary";
import { getCoachOnboardingChecklistState } from "@/lib/coach/onboarding";
import ClientsTable, { type ClientRow } from "./ClientsTable";
import CoachSetupChecklist from "@/components/coach/CoachSetupChecklist";
import CoachOnboardingChecklist from "@/components/coach/CoachOnboardingChecklist";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import Alert from "@/components/ui/Alert";
import Card from "@/components/ui/Card";

export const metadata: Metadata = {
  title: "Coach · Dashboard",
  robots: { index: false, follow: false },
};

function relativeDays(iso: string | null): number | null {
  if (!iso) return null;
  return Math.floor((Date.now() - new Date(iso).getTime()) / (24 * 60 * 60 * 1000));
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * /coach — main dashboard. Aggregates the metrics this layout needs at the
 * top, then renders a filterable client table.
 *
 * Gating: the parent layout already enforces role and active-subscription.
 * We re-check the sub here only to derive headline numbers.
 */
export default async function CoachDashboardPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();

  const [profile, customers, sub, limit, onboarding] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT p.coach_connection_code AS coach_connection_code,
                cp.short_bio           AS short_bio,
                cp.avatar_r2_key       AS avatar_r2_key
         FROM profiles p
         LEFT JOIN coach_profiles cp ON cp.id = p.id
         WHERE p.id = ? LIMIT 1`,
      )
      .bind(user.id)
      .first<{
        coach_connection_code: string | null;
        short_bio: string | null;
        avatar_r2_key: string | null;
      }>(),
    listConnectedCustomers(user.id),
    getCoachSubscriptionState(user.id),
    getClientLimitState(user.id),
    // Post-approval checklist; null = completed/dismissed/legacy coach
    // (legacy coaches get a completed row backfilled inside the helper).
    getCoachOnboardingChecklistState(user.id),
  ]);

  // Enrich each connected customer with health signals via grouped queries.
  const customerIds = customers.map((c) => c.customerId);
  type PlaidItemRow   = { user_id: string; status: "active" | "needs_reauth" | "disconnected" };
  type BudgetSumRow   = { user_id: string; budgeted: number };
  type SpendRow       = { user_id: string; spent: number };
  type ActivityRow    = { id: string; last_active_at: string | null; household_id: string | null };
  type CadenceRow     = { client_id: string; next_session_at: string | null };

  const now2          = new Date();
  const monthStart    = `${now2.getUTCFullYear()}-${String(now2.getUTCMonth() + 1).padStart(2, "0")}-01`;

  let plaidItems:       PlaidItemRow[] = [];
  let budgetSums:       BudgetSumRow[] = [];
  let spendRows:        SpendRow[]     = [];
  let profilesActivity: ActivityRow[]  = [];
  let cadenceRows:      CadenceRow[]   = [];

  // Depends only on customerIds — start it now so its multi-query work overlaps
  // the chunked roster queries below instead of running serially after them.
  const budgetSummariesPromise = buildClientBudgetSummaries(customerIds, env);

  if (customerIds.length > 0) {
    // D1 caps bound params at ~100. A Pro coach has an UNLIMITED client roster,
    // so an unsharded `IN (...)` over the full id list crashes the page load at
    // 99+ clients. Chunk every IN query (the spend query below already does).
    // ID_CHUNK=90 leaves headroom for each query's +1 extra bind (month /
    // coach_id). Mirrors lib/coach/roster.ts.
    const ID_CHUNK = 90;
    const idChunks = chunk(customerIds, ID_CHUNK);
    const ph = (ids: string[]) => ids.map(() => "?").join(",");

    const [pChunks, bChunks, paChunks, cadChunks] = await Promise.all([
      Promise.all(idChunks.map((ids) =>
        env.DB_CORE
          .prepare(`SELECT user_id, status FROM plaid_items WHERE user_id IN (${ph(ids)})`)
          .bind(...ids)
          .all<PlaidItemRow>(),
      )),
      Promise.all(idChunks.map((ids) =>
        env.DB_CORE
          .prepare(`SELECT user_id, COALESCE(SUM(amount_cents),0) AS budgeted FROM budgets WHERE user_id IN (${ph(ids)}) AND month = ? GROUP BY user_id`)
          .bind(...ids, monthStart)
          .all<BudgetSumRow>(),
      )),
      Promise.all(idChunks.map((ids) =>
        env.DB_CORE
          .prepare(`SELECT id, last_active_at, household_id FROM profiles WHERE id IN (${ph(ids)})`)
          .bind(...ids)
          .all<ActivityRow>(),
      )),
      Promise.all(idChunks.map((ids) =>
        env.DB_SESSIONS
          .prepare(`SELECT client_id, next_session_at FROM coach_meeting_cadences WHERE coach_id = ? AND client_id IN (${ph(ids)})`)
          .bind(user.id, ...ids)
          .all<CadenceRow>()
          .catch(() => ({ results: [] as CadenceRow[] })),
      )),
    ]);
    plaidItems       = pChunks.flatMap((r) => r.results   ?? []);
    budgetSums       = bChunks.flatMap((r) => r.results   ?? []);
    profilesActivity = paChunks.flatMap((r) => r.results  ?? []);
    cadenceRows      = cadChunks.flatMap((r) => r.results ?? []);

    // Household-aware "spent this month" per client (Gap 2): expand each client
    // to their household and attribute member spend back to the client, so the
    // figure matches the client's own household-scoped dashboard. Chunked over
    // the expanded member set (transfer/reward exclusion binds per member) to
    // stay under D1's 100-bound-param ceiling — mirrors lib/coach/roster.ts.
    const SPEND_CHUNK = 12;
    const membersByClient = await getHouseholdMembersForUsers(customerIds, env);
    const householdOf = (uid: string): string[] => membersByClient.get(uid) ?? [uid];
    const expandedAll = [...new Set(customerIds.flatMap(householdOf))];
    const memberSpend = new Map<string, number>();
    for (let i = 0; i < expandedAll.length; i += SPEND_CHUNK) {
      const slice = expandedAll.slice(i, i + SPEND_CHUNK);
      const sph = slice.map(() => "?").join(",");
      const exCats = await getCashflowExcludedCategoryIdsForUsers(slice, env);
      const exCl = transferExclusionClause(exCats);
      const { results } = await ledgerForUser(slice[0]!, env)
        .prepare(
          `SELECT user_id, COALESCE(SUM(amount_cents),0) AS spent FROM transactions WHERE user_id IN (${sph}) AND date >= ? AND amount_cents > 0${exCl.sql} GROUP BY user_id`,
        )
        .bind(...slice, monthStart, ...exCl.binds)
        .all<SpendRow>();
      for (const r of results ?? []) memberSpend.set(r.user_id, r.spent);
    }
    spendRows = customerIds.map((cid) => ({
      user_id: cid,
      spent:   householdOf(cid).reduce((s, m) => s + (memberSpend.get(m) ?? 0), 0),
    }));
  }

  const plaidByUser    = new Map<string, "active" | "needs_reauth" | "disconnected" | null>();
  for (const u of customerIds) plaidByUser.set(u, null);
  for (const r of plaidItems) plaidByUser.set(r.user_id, r.status);

  const budgetedByUser = new Map<string, number>(budgetSums.map((b) => [b.user_id, b.budgeted]));
  const spentByUser    = new Map<string, number>(spendRows.map((s) => [s.user_id, s.spent]));
  const activityByUser = new Map<string, string | null>(
    profilesActivity.map((p) => [p.id, p.last_active_at]),
  );
  const nextSessionByUser = new Map<string, string | null>(
    cadenceRows.map((c) => [c.client_id, c.next_session_at]),
  );

  // Household sharing (Gap 2): resolve partner names for clients in a
  // household so the table shows ONE card with a "Household" badge.
  const householdByUser = new Map<string, string>();
  for (const p of profilesActivity) {
    if (p.household_id) householdByUser.set(p.id, p.household_id);
  }
  const householdMembers = new Map<string, Array<{ id: string; full_name: string | null }>>();
  const distinctHouseholdIds = [...new Set(householdByUser.values())];
  if (distinctHouseholdIds.length > 0) {
    const hhPh = distinctHouseholdIds.map(() => "?").join(",");
    const { results: hhRows } = await env.DB_CORE
      .prepare(`SELECT id, household_id, full_name FROM profiles WHERE household_id IN (${hhPh})`)
      .bind(...distinctHouseholdIds)
      .all<{ id: string; household_id: string; full_name: string | null }>();
    for (const r of hhRows ?? []) {
      const list = householdMembers.get(r.household_id) ?? [];
      list.push({ id: r.id, full_name: r.full_name });
      householdMembers.set(r.household_id, list);
    }
  }

  // Budget-method rollups (Plan Ahead three-bucket summary + setup status) —
  // same helper the REST roster uses so web and mobile can't drift. Started
  // above so it ran in parallel with the roster queries.
  const budgetSummaries = await budgetSummariesPromise;

  const enrichedRows: ClientRow[] = customers.map((c) => {
    const plaid       = plaidByUser.get(c.customerId);
    const plaidStatus = plaid === "active"       ? "healthy"
                       : plaid === "needs_reauth" ? "needs_reauth"
                       :                            "no_connection";
    const budgeted    = budgetedByUser.get(c.customerId) ?? 0;
    const spent       = spentByUser.get(c.customerId) ?? 0;
    const hasBudget   = budgeted > 0;
    const summary     = budgetSummaries.get(c.customerId)?.summary ?? null;
    const lastActiveAt    = activityByUser.get(c.customerId) ?? null;
    const nextSessionAt   = nextSessionByUser.get(c.customerId) ?? null;

    // Budget health: needs bank sync + budget set + not over budget by >10%.
    // Method clients (PYF/zero-based/envelope/etc.) have no legacy `budgets`
    // rows, so when a method setup is complete we map its rollup status
    // instead of mis-reporting "no_data". Keep in lockstep with
    // lib/coach/roster.ts (the REST mirror).
    let budgetHealth: ClientRow["budgetHealth"] = "no_data";
    if (plaidStatus === "needs_reauth") {
      budgetHealth = "needs_attention";
    } else if (plaidStatus === "no_connection") {
      budgetHealth = "no_data";
    } else if (hasBudget) {
      budgetHealth = spent > budgeted * 1.1 ? "over_budget" : "on_track";
    } else if (summary?.setupComplete) {
      budgetHealth =
        summary.status === "over_budget"     ? "over_budget"
        : summary.status === "needs_attention" ? "needs_attention"
        : summary.status === "on_track"        ? "on_track"
        : "no_data"; // not_started / in_progress — no usable budget yet
    } else {
      budgetHealth = "no_data";
    }

    return {
      customerId:   c.customerId,
      fullName:     c.fullName,
      connectedAt:  c.connectedAt,
      lastActiveAt,
      nextSessionAt,
      plaidStatus,
      hasBudget,
      budgetHealth,
      budgetedCents: budgeted,
      spentCents:    spent,
      budgetSummary: summary,
      methodChangedAt: c.methodChangedAt,
      subscriptionEndedAt: c.subscriptionEndedAt,
      household: (() => {
        const hhId = householdByUser.get(c.customerId);
        const partners = hhId
          ? (householdMembers.get(hhId) ?? []).filter((m) => m.id !== c.customerId)
          : [];
        return { hasPartner: partners.length > 0, partnerName: partners[0]?.full_name ?? null };
      })(),
    };
  });

  // Headline metrics
  const totalClients      = enrichedRows.length;
  const activeThisWeek    = enrichedRows.filter((r) => {
    const d = relativeDays(r.lastActiveAt);
    return d !== null && d <= 7;
  }).length;
  const needAttention     = enrichedRows.filter((r) => r.budgetHealth === "needs_attention" || r.budgetHealth === "over_budget").length;
  const inactive30Plus    = enrichedRows.filter((r) => {
    const d = relativeDays(r.lastActiveAt);
    return d !== null && d > 30;
  }).length;

  return (
    <PageShell width="full">
      <PageHeader
        eyebrow="Coach"
        title="Your Clients"
        description={
          profile?.coach_connection_code ? (
            <>
              Your code:{" "}
              <code className="px-2 py-1 bg-stone-100 dark:bg-ink-750 rounded font-mono text-brand-green dark:text-emerald-400">
                {profile.coach_connection_code}
              </code>
              {" — "}
              <Link href="/coach/invite" className="text-brand-green dark:text-emerald-400 underline">Invite a client</Link>
            </>
          ) : undefined
        }
      />

      {/* Post-approval onboarding checklist (Gap 10) takes precedence; the
          profile setup card returns once it's completed/dismissed so the two
          never stack. */}
      {onboarding ? (
        <CoachOnboardingChecklist
          stepMethodologySet={onboarding.progress.stepMethodologySet}
          stepCustomTemplateCreated={onboarding.progress.stepCustomTemplateCreated}
          stepFirstClientInvited={onboarding.progress.stepFirstClientInvited}
          stepFirstSessionNote={onboarding.progress.stepFirstSessionNote}
          customStepApplicable={onboarding.customStepApplicable}
          allDone={onboarding.allDone}
        />
      ) : (() => {
        const hasPhoto   = !!profile?.avatar_r2_key;
        const hasBio     = !!profile?.short_bio?.trim();
        const hasClients = enrichedRows.length > 0;
        // Hide the checklist only once every step is genuinely done.
        if (hasPhoto && hasBio && hasClients) return null;
        return (
          <CoachSetupChecklist
            hasPhoto={hasPhoto}
            hasBio={hasBio}
            hasClients={hasClients}
            connectionCode={profile?.coach_connection_code ?? null}
          />
        );
      })()}

      {/* Summary cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-8">
        <Stat label="Total clients" value={`${totalClients}${sub.clientLimit ? ` / ${sub.clientLimit}` : ""}`} sub={sub.plan ? `${sub.plan} plan` : "no plan"} />
        <Stat label="Active This Week"   value={String(activeThisWeek)} />
        <Stat label="Need Attention"      value={String(needAttention)}    tone={needAttention > 0 ? "warn" : undefined} />
        <Stat label="Inactive 30+ Days"   value={String(inactive30Plus)}   tone={inactive30Plus > 0 ? "warn" : undefined} />
      </div>

      {limit.pct >= 0.8 && limit.limit > 0 && (
        <Alert variant="warning" className="mb-6">
          You&apos;ve used {limit.active} of {limit.limit} client slots ({Math.round(limit.pct * 100)}%).{" "}
          <Link href="/coach/settings?tab=billing" className="underline font-semibold">Upgrade plan</Link>
        </Alert>
      )}

      {enrichedRows.length === 0 ? (
        <Card shadow={false} className="p-10 text-center">
          <h2 className="text-lg font-bold text-brand-black dark:text-ink-50 mb-2">
            Ready to bring on your first client?
          </h2>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 max-w-md mx-auto mb-5">
            Invite a client to get started. They&apos;ll connect their accounts and set up
            their budget in about 5 minutes.
            {profile?.coach_connection_code && (
              <>
                {" "}Or share your code{" "}
                <strong className="text-brand-green dark:text-emerald-400">{profile.coach_connection_code}</strong>.
              </>
            )}
          </p>
          <Link
            href="/coach/invite"
            className="inline-block px-6 py-3 rounded-xl bg-brand-green dark:bg-pine-deep text-white font-bold text-sm hover:bg-brand-green/85"
          >
            Invite a client
          </Link>
        </Card>
      ) : (
        <ClientsTable rows={enrichedRows} />
      )}
    </PageShell>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "warn" }) {
  const v = tone === "warn" ? "text-amber-600" : "text-brand-black dark:text-ink-50";
  return (
    <Card className="p-5">
      <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider mb-2">{label}</p>
      <p className={`text-2xl font-bold ${v}`}>{value}</p>
      {sub && <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1">{sub}</p>}
    </Card>
  );
}
