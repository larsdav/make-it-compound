/**
 * Coach client roster — the REST-mirror twin of the enrichment the web coach
 * dashboard does inline (app/(coach)/coach/page.tsx). Keep the health math in
 * lockstep with that page: plaidStatus from plaid_items.status, budgetHealth
 * over-budget at spent > budgeted * 1.1, needs_attention on Plaid re-auth.
 *
 * Used by GET /api/coach/clients and GET /api/coach/clients/[clientId]
 * (mobile coach screens). Session-note fields are coach-private — callers
 * must pass `includeNotes: false` for admin-bypass viewers.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { listConnectedCustomers } from "@/lib/coach/access";
import { ledgerForUser } from "@/lib/db/ledger";
import {
  getCashflowExcludedCategoryIdsForUsers,
  transferExclusionClause,
} from "@/lib/categories/system";
import { buildClientBudgetSummaries } from "@/lib/budget-methods/coach-summary";
import { getHouseholdMembersForUsers } from "@/lib/household";
import type { CoachClientResponse } from "@/schemas/api/responses";

/**
 * D1 caps bound params at 100 — keep each IN(...) chunk small enough that
 * user ids + per-chunk excluded category ids stay well under it (repo
 * convention: target ≤90, leaving headroom under the hard ceiling).
 *
 * CHUNK governs the 5 cheap per-client queries below (plaid/budgets/
 * activity/plans/notes): each binds `ids.length` (≤ CHUNK) plus at most one
 * fixed bind (coachId or monthStart) — e.g. `notes` at CHUNK=30 binds
 * 1 + 30 = 31. Safe up to CHUNK≈89.
 *
 * The SPEND query can't share CHUNK directly, so it is sub-chunked
 * independently at SPEND_SUBCHUNK (see getHouseholdMembersForUsers below +
 * that query's own comment): it binds the household-EXPANDED id list
 * (households cap at 2 members, so ≤2×N) PLUS the transfer/reward excluded-
 * category ids for every one of those N expanded members (~3 ids/member
 * empirically, per lib/categories/system.ts's categories.kind IN
 * ('transfer','reward') scan — one to a few Plaid-seeded categories per
 * connected user). Modeled as a single CHUNK, worst case is
 * 2×CHUNK (expanded ids) + 1 (month) + 3×2×CHUNK (excluded ids) = 8×CHUNK+1,
 * which only stays ≤90 up to CHUNK≈11 — barely above the pre-fix value and
 * not worth the churn. Instead the spend query is decoupled from the outer
 * per-client CHUNK and sub-chunked on its OWN, already-expanded id list at
 * SPEND_SUBCHUNK, each sub-batch resolving an excluded-category list scoped
 * to just its own members (not the full expansion) — see below.
 */
const CHUNK = 30;

/**
 * Sub-chunk size for the SPEND query only (see CHUNK's comment above): binds
 * = ids + month(1) + ~3×ids excluded-category ids ⇒ 4×SPEND_SUBCHUNK + 1 ≤ 90
 * ⇒ SPEND_SUBCHUNK ≤ 22.25. 20 leaves comfortable margin (4×20+1=81) given
 * "~3 excluded ids per member" is an empirical estimate, not a hard bound.
 */
const SPEND_SUBCHUNK = 20;

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export interface CoachRoster {
  clients:          CoachClientResponse[];
  sessionsThisWeek: number;
}

export async function buildCoachRoster(coachId: string): Promise<CoachRoster> {
  const env = await getEnvAsync();
  const customers = await listConnectedCustomers(coachId);
  const customerIds = customers.map((c) => c.customerId);

  const now = new Date();
  const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const weekAgoIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  const plaidByUser     = new Map<string, "active" | "needs_reauth" | "disconnected">();
  const budgetedByUser  = new Map<string, number>();
  const spentByUser     = new Map<string, number>();
  const activityByUser  = new Map<string, string | null>();
  const planByUser      = new Map<string, string>();
  const lastNoteByUser  = new Map<string, string>();
  const householdByUser = new Map<string, string>();

  // Chunks are independent (disjoint client ids) — fan them out instead of
  // paying one round of latency per 10 clients. The budget-method rollup and
  // the sessions-this-week count don't depend on the chunk reads, so they
  // run concurrently too.
  const budgetSummariesPromise = buildClientBudgetSummaries(customerIds, env);
  const weekRowPromise = env.DB_SESSIONS
    .prepare(
      "SELECT COUNT(*) AS n FROM session_notes WHERE coach_id = ? AND created_at >= ?",
    )
    .bind(coachId, weekAgoIso)
    .first<{ n: number }>()
    .catch(() => null);

  await Promise.all(chunk(customerIds, CHUNK).map(async (ids) => {
    const ph = ids.map(() => "?").join(",");
    // Household expansion (Gap 2): the "spent this month" figure spans each
    // client's household so it matches what the client sees on their own
    // dashboard. Households cap at 2 members, so ≤2× the chunk.
    const membersByClient = await getHouseholdMembersForUsers(ids, env);
    const householdOf = (uid: string): string[] => membersByClient.get(uid) ?? [uid];
    const expandedIds = [...new Set(ids.flatMap(householdOf))];

    // Spend is sub-chunked independently of CHUNK (see CHUNK's doc comment) —
    // each sub-batch resolves its OWN excluded-category list scoped to just
    // its members (not the full expansion), keeping every spend query's bind
    // count small regardless of how large the outer per-client CHUNK is. Runs
    // as one of the Promise.all branches below so it stays concurrent with
    // the other 5 queries, not serialized in front of them.
    const spendP = (async () => {
      const memberSpend = new Map<string, number>();
      await Promise.all(chunk(expandedIds, SPEND_SUBCHUNK).map(async (idsSlice) => {
        const excludedCatIds = await getCashflowExcludedCategoryIdsForUsers(idsSlice, env);
        const cashExcl = transferExclusionClause(excludedCatIds);
        const slicePh = idsSlice.map(() => "?").join(",");
        // Cross-tenant roster read routed via the sub-batch's first client's
        // store — same routing the web coach dashboard uses (correct under
        // Postgres co-location; per-user D1 sharding would need per-client
        // fan-out).
        const { results } = await ledgerForUser(idsSlice[0]!, env)
          .prepare(
            `SELECT user_id, COALESCE(SUM(amount_cents),0) AS spent FROM transactions
             WHERE user_id IN (${slicePh}) AND date >= ? AND amount_cents > 0${cashExcl.sql}
             GROUP BY user_id`,
          )
          .bind(...idsSlice, monthStart, ...cashExcl.binds)
          .all<{ user_id: string; spent: number }>();
        for (const r of results ?? []) memberSpend.set(r.user_id, r.spent);
      }));
      return memberSpend;
    })();

    const [plaid, budgets, activity, plans, notes, memberSpend] = await Promise.all([
      env.DB_CORE
        .prepare(`SELECT user_id, status FROM plaid_items WHERE user_id IN (${ph})`)
        .bind(...ids)
        .all<{ user_id: string; status: "active" | "needs_reauth" | "disconnected" }>(),
      env.DB_CORE
        .prepare(
          `SELECT user_id, COALESCE(SUM(amount_cents),0) AS budgeted FROM budgets
           WHERE user_id IN (${ph}) AND month = ? GROUP BY user_id`,
        )
        .bind(...ids, monthStart)
        .all<{ user_id: string; budgeted: number }>(),
      env.DB_CORE
        .prepare(`SELECT id, last_active_at, household_id FROM profiles WHERE id IN (${ph})`)
        .bind(...ids)
        .all<{ id: string; last_active_at: string | null; household_id: string | null }>(),
      env.DB_CORE
        .prepare(`SELECT user_id, plan FROM subscriptions WHERE user_id IN (${ph})`)
        .bind(...ids)
        .all<{ user_id: string; plan: string }>(),
      env.DB_SESSIONS
        .prepare(
          `SELECT client_id, MAX(session_date) AS last_session FROM session_notes
           WHERE coach_id = ? AND client_id IN (${ph}) GROUP BY client_id`,
        )
        .bind(coachId, ...ids)
        .all<{ client_id: string; last_session: string }>()
        .catch(() => ({ results: [] as Array<{ client_id: string; last_session: string }> })),
      spendP,
    ]);

    for (const r of plaid.results ?? []) plaidByUser.set(r.user_id, r.status);
    for (const r of budgets.results ?? []) budgetedByUser.set(r.user_id, r.budgeted);
    // Attribute each household member's spend back to the client (owner) card so
    // the roster's "spent" matches the client's household-scoped dashboard.
    for (const cid of ids) {
      spentByUser.set(cid, householdOf(cid).reduce((s, m) => s + (memberSpend.get(m) ?? 0), 0));
    }
    for (const r of activity.results ?? []) {
      activityByUser.set(r.id, r.last_active_at);
      if (r.household_id) householdByUser.set(r.id, r.household_id);
    }
    for (const r of plans.results ?? []) planByUser.set(r.user_id, r.plan);
    for (const r of notes.results ?? []) lastNoteByUser.set(r.client_id, r.last_session);
  }));

  // Household sharing (Gap 2): one query over the distinct household ids
  // resolves every member name, so a shared-budget client gets a
  // "Household — Owner & Partner" badge instead of a second client card.
  // (Needs householdByUser, so it runs after the chunk fan-out; the chunks
  // themselves are independent of each other.)
  const householdMembers = new Map<string, Array<{ id: string; full_name: string | null }>>();
  const householdIds = [...new Set(householdByUser.values())];
  await Promise.all(chunk(householdIds, 50).map(async (ids) => {
    const ph = ids.map(() => "?").join(",");
    const { results } = await env.DB_CORE
      .prepare(`SELECT id, household_id, full_name FROM profiles WHERE household_id IN (${ph})`)
      .bind(...ids)
      .all<{ id: string; household_id: string; full_name: string | null }>();
    for (const r of results ?? []) {
      const list = householdMembers.get(r.household_id) ?? [];
      list.push({ id: r.id, full_name: r.full_name });
      householdMembers.set(r.household_id, list);
    }
  }));

  // Budget-method rollups (Plan Ahead three-bucket summary + setup status) —
  // shared with the web coach dashboard via lib/budget-methods/coach-summary.
  const [budgetSummaries, weekRow] = await Promise.all([budgetSummariesPromise, weekRowPromise]);

  const clients: CoachClientResponse[] = customers.map((c) => {
    const plaid = plaidByUser.get(c.customerId) ?? null;
    const plaidStatus =
      plaid === "active"       ? ("healthy" as const)
      : plaid === "needs_reauth" ? ("needs_reauth" as const)
      :                            ("no_connection" as const);
    const budgeted  = budgetedByUser.get(c.customerId) ?? 0;
    const spent     = spentByUser.get(c.customerId) ?? 0;
    const hasBudget = budgeted > 0;
    const summary   = budgetSummaries.get(c.customerId)?.summary;

    // Same derivation as the web coach dashboard — keep in lockstep.
    // Method clients (PYF/zero-based/envelope/etc.) have no legacy `budgets`
    // rows, so `budgeted` is 0 — falling through to "no_data" hid their real
    // standing. When a method setup is complete, map its rollup status
    // instead of mis-reporting "no budget yet".
    let budgetHealth: CoachClientResponse["budgetHealth"];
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

    const householdId = householdByUser.get(c.customerId);
    const partners = householdId
      ? (householdMembers.get(householdId) ?? []).filter((m) => m.id !== c.customerId)
      : [];

    return {
      clientId:      c.customerId,
      fullName:      c.fullName,
      connectedAt:   c.connectedAt,
      lastActiveAt:  activityByUser.get(c.customerId) ?? null,
      plaidStatus,
      budgetHealth,
      budgetedCents: budgeted,
      spentCents:    spent,
      planTier:      planByUser.get(c.customerId) ?? null,
      lastSessionAt: lastNoteByUser.get(c.customerId) ?? null,
      budgetSummary: summary,
      methodChangedAt: c.methodChangedAt,
      subscriptionEndedAt: c.subscriptionEndedAt,
      household: {
        hasPartner:  partners.length > 0,
        partnerName: partners[0]?.full_name ?? null,
      },
    };
  });

  return { clients, sessionsThisWeek: weekRow?.n ?? 0 };
}
