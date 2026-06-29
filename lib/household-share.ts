/**
 * Server-side helpers for the household read-only share feature.
 * Used by /api/share/* and /share/[id] page.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { cashflowExclusionClauseForUsers } from "@/lib/categories/system";
import { sumHouseholdDeclaredIncomeCents } from "@/lib/income";

const SHARE_TTL_MS    = 30 * 24 * 60 * 60 * 1000;
export const MAX_ACTIVE_LINKS_PER_USER = 3;

export interface ShareLinkRow {
  id:             string;
  user_id:        string;
  label:          string | null;
  expires_at:     string;
  revoked_at:     string | null;
  created_at:     string;
  last_viewed_at: string | null;
}

export interface SharedBudgetSummary {
  ownerFirstName: string;
  currentMonth:   string;
  budgetSummary: {
    totalIncome:      number;
    totalSpent:       number;
    remainingBudget:  number;
    topCategories:    Array<{ name: string; amount: number; percentOfIncome: number }>;
  };
  expiresAt: string;
}

export function newShareExpiry(): string {
  return new Date(Date.now() + SHARE_TTL_MS).toISOString();
}

export async function countActiveLinks(userId: string, env: CompoundEnv): Promise<number> {
  const row = await env.DB_CORE
    .prepare(
      `SELECT COUNT(*) AS n FROM household_share_links
       WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?`,
    )
    .bind(userId, new Date().toISOString())
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/**
 * Look up a share link by id. Returns null if missing, revoked, or expired.
 */
export async function loadActiveLink(id: string, env: CompoundEnv): Promise<ShareLinkRow | null> {
  const row = await env.DB_CORE
    .prepare(
      `SELECT id, user_id, label, expires_at, revoked_at, created_at, last_viewed_at
       FROM household_share_links WHERE id = ? LIMIT 1`,
    )
    .bind(id)
    .first<ShareLinkRow>();
  if (!row) return null;
  if (row.revoked_at) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;
  return row;
}

/**
 * Aggregate the owner's current-month budget — totals + top-5 categories.
 * Never returns individual transactions, merchants, or descriptions. This
 * is the privacy contract for the public share page.
 */
export async function buildSharedSummary(
  link: ShareLinkRow,
  env:  CompoundEnv,
): Promise<SharedBudgetSummary | null> {
  const profile = await env.DB_CORE
    .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
    .bind(link.user_id)
    .first<{ full_name: string | null }>();
  if (!profile) return null;

  const firstName = (profile.full_name?.split(" ")[0] ?? "Your partner").trim() || "Your partner";

  // Household-combined (the feature IS the "household share"): income sums every
  // member's declared income and spend sums the whole household, matching the
  // in-app household view the link owner sees. A solo owner's household is just
  // them, so this is a no-op for non-household users.
  const scope = await getHouseholdReadScope(link.user_id, env);
  const totalIncome = (await sumHouseholdDeclaredIncomeCents(scope.userIds, env)) / 100;

  // Current month window (UTC) — first of this month → first of next.
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const monthEnd   = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));

  // Canonical household transfer+reward exclusion — matches the monthly report's
  // spend sum, and keeps a partner's cashback out of the spend total.
  const excl = await cashflowExclusionClauseForUsers(scope.userIds, env);
  const sc   = householdScopeSql(scope, "user_id");

  const monthStartStr = monthStart.toISOString().slice(0, 10);
  const monthEndStr   = monthEnd.toISOString().slice(0, 10);

  const ledger = ledgerForUser(link.user_id, env);
  const [{ results }, totalRow] = await Promise.all([
    ledger
      .prepare(
        `SELECT category_id, SUM(amount_cents) AS total_cents
         FROM transactions
         WHERE ${sc.whereClause} AND date >= ? AND date < ? AND amount_cents > 0${excl.sql}
         GROUP BY category_id
         ORDER BY total_cents DESC
         LIMIT 5`,
      )
      .bind(...sc.binds, monthStartStr, monthEndStr, ...excl.binds)
      .all<{ category_id: string | null; total_cents: number }>(),
    // Total spend across ALL categories (not just the top 5) — otherwise
    // `remainingBudget` is overstated for users with >5 spending categories.
    ledger
      .prepare(
        `SELECT COALESCE(SUM(amount_cents), 0) AS total_cents
         FROM transactions
         WHERE ${sc.whereClause} AND date >= ? AND date < ? AND amount_cents > 0${excl.sql}`,
      )
      .bind(...sc.binds, monthStartStr, monthEndStr, ...excl.binds)
      .first<{ total_cents: number }>(),
  ]);

  const catIds = (results ?? []).map((r) => r.category_id).filter((x): x is string => !!x);
  const nameById = new Map<string, string>();
  if (catIds.length > 0) {
    const ph = catIds.map(() => "?").join(",");
    const cats = await env.DB_CORE
      .prepare(`SELECT id, name FROM categories WHERE id IN (${ph})`)
      .bind(...catIds)
      .all<{ id: string; name: string }>();
    for (const c of cats.results ?? []) nameById.set(c.id, c.name);
  }

  const topCategories = (results ?? []).map((r) => {
    const dollars = r.total_cents / 100;
    return {
      name:            r.category_id ? nameById.get(r.category_id) ?? "Other" : "Uncategorized",
      amount:          dollars,
      percentOfIncome: totalIncome > 0 ? Math.round((dollars / totalIncome) * 100) : 0,
    };
  });

  const totalSpent = (totalRow?.total_cents ?? 0) / 100;

  return {
    ownerFirstName: firstName,
    currentMonth:   now.toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }),
    budgetSummary: {
      totalIncome,
      totalSpent,
      remainingBudget: Math.max(totalIncome - totalSpent, 0),
      topCategories,
    },
    expiresAt: link.expires_at,
  };
}
