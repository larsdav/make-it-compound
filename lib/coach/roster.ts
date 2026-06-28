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

/** D1 caps bound params at 100 — keep each IN(...) chunk small enough that
 *  user ids + per-chunk excluded category ids stay well under it. */
const CHUNK = 10;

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
    // dashboard. Households cap at 2 members, so ≤2× the chunk → ids + month +
    // ~3 system-category ids per member stays under D1's 100-param ceiling.
    const membersByClient = await getHouseholdMembersForUsers(ids, env);
    const householdOf = (uid: string): string[] => membersByClient.get(uid) ?? [uid];
    const expandedIds = [...new Set(ids.flatMap(householdOf))];
    const expandedPh = expandedIds.map(() => "?").join(",");
    const excludedCatIds = await getCashflowExcludedCategoryIdsForUsers(expandedIds, env);
    const cashExcl = transferExclusionClause(excludedCatIds);

    const [plaid, budgets, spend, activity, plans, notes] = await Promise.all([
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
      // Cross-tenant roster read routed via the chunk's first client's store —
      // same routing the web coach dashboard uses (correct under Postgres
      // co-location; per-user D1 sharding would need per-client fan-out).
      ledgerForUser(expandedIds[0]!, env)
        .prepare(
          `SELECT user_id, COALESCE(SUM(amount_cents),0) AS spent FROM transactions
           WHERE user_id IN (${expandedPh}) AND date >= ? AND amount_cents > 0${cashExcl.sql}
           GROUP BY user_id`,
        )
        .bind(...expandedIds, monthStart, ...cashExcl.binds)
        .all<{ user_id: string; spent: number }>(),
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
    ]);

    for (const r of plaid.results ?? []) plaidByUser.set(r.user_id, r.status);
    for (const r of budgets.results ?? []) budgetedByUser.set(r.user_id, r.budgeted);
    // Attribute each household member's spend back to the client (owner) card so
    // the roster's "spent" matches the client's household-scoped dashboard.
    const memberSpend = new Map<string, number>();
    for (const r of spend.results ?? []) memberSpend.set(r.user_id, r.spent);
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
