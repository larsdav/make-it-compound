/**
 * Default categories seeded for every new user on first sign-in.
 *
 * The list is intentionally short — twenty categories covers ~95% of the
 * typical middle-income family's spending and keeps the budget editor from
 * feeling overwhelming. Users add, archive, or rename via Settings →
 * Categories. The "Uncategorized" bucket is the safety net Plaid sync
 * defaults to when AI classification gives up.
 *
 * Sort order leaves gaps (10, 20, 30 …) so users can slip a new category
 * between two existing ones without re-numbering the whole list.
 */

import type { D1Database } from "@cloudflare/workers-types";
import type { FlowRole } from "@/lib/categories/flow-role";

export interface DefaultCategory {
  name: string;
  icon: string;
  color: string;
  is_income: boolean;
  sort_order: number;
  /**
   * Category semantics. Defaults to 'expense' when omitted. 'transfer' rows
   * (e.g. moving money to savings) are excluded from both spend and income
   * aggregates via `transferExclusionClause`, so saving money doesn't read as
   * spending and suppress the savings rate.
   */
  kind?: "expense" | "transfer" | "reward";
  /**
   * Wealth-building reporting tag (migration 0061), orthogonal to `kind`.
   * Drives the wealth-building rollup + budget grouping only — never an
   * aggregate. CONTRACT: any default with flow_role 'saving' | 'investing' |
   * 'debt_paydown' MUST also set kind:'transfer' (a guard test enforces this),
   * or savings-rate double-counts the contribution as spending (migration 0060).
   */
  flow_role?: FlowRole;
}

export const DEFAULT_CATEGORIES: ReadonlyArray<DefaultCategory> = [
  // ── Income ───────────────────────────────────────────────────────────────
  { name: "Paycheck",            icon: "💰", color: "#1C8A64", is_income: true,  sort_order:   0 },
  { name: "Other Income",        icon: "💵", color: "#0E5A41", is_income: true,  sort_order:  10 },

  // ── Housing & utilities ──────────────────────────────────────────────────
  { name: "Rent / Mortgage",     icon: "🏠", color: "#D9952B", is_income: false, sort_order:  20 },
  { name: "Utilities",           icon: "💡", color: "#8b5cf6", is_income: false, sort_order:  30 },
  { name: "Internet / Phone",    icon: "📡", color: "#3b82f6", is_income: false, sort_order:  40 },

  // ── Health ───────────────────────────────────────────────────────────────
  { name: "Health Insurance",    icon: "🏥", color: "#C0392B", is_income: false, sort_order:  50 },
  { name: "Pharmacy",            icon: "💊", color: "#06b6d4", is_income: false, sort_order:  60 },

  // ── Food ─────────────────────────────────────────────────────────────────
  { name: "Groceries",           icon: "🛒", color: "#f59e0b", is_income: false, sort_order:  70 },
  { name: "Restaurants",         icon: "🍽️", color: "#9C6210", is_income: false, sort_order:  80 },
  { name: "Coffee",              icon: "☕", color: "#a16207", is_income: false, sort_order:  90 },

  // ── Transport ────────────────────────────────────────────────────────────
  { name: "Gas",                 icon: "⛽", color: "#ef4444", is_income: false, sort_order: 100 },
  { name: "Car Payment",         icon: "🚗", color: "#7c3aed", is_income: false, sort_order: 110 },
  { name: "Rideshare",           icon: "🚕", color: "#a855f7", is_income: false, sort_order: 120 },

  // ── Personal ─────────────────────────────────────────────────────────────
  { name: "Gym",                 icon: "🏋️", color: "#14b8a6", is_income: false, sort_order: 130 },
  { name: "Personal Care",       icon: "✂️", color: "#0E5A41", is_income: false, sort_order: 140 },

  // ── Lifestyle ────────────────────────────────────────────────────────────
  { name: "Streaming",           icon: "📺", color: "#0284c7", is_income: false, sort_order: 150 },
  { name: "Entertainment",       icon: "🎉", color: "#0ea5e9", is_income: false, sort_order: 160 },
  { name: "Shopping",            icon: "🛍️", color: "#ec4899", is_income: false, sort_order: 170 },
  // Amazon was a dedicated category but removed because spend there spans
  // food/personal-care/electronics/household — too broad to be useful.
  // Existing user Amazon rows are migrated to Shopping by the deploy hook.
  { name: "Travel",              icon: "✈️", color: "#0891b2", is_income: false, sort_order: 185 },

  // ── Future / wealth ──────────────────────────────────────────────────────
  // kind:'transfer' keeps these OUT of spend/savings-rate aggregates; flow_role
  // tags them IN for the wealth-building rollup + budget grouping. Both are
  // required together — see the guard test in default-categories-flow-role.test.
  { name: "Savings Transfer",    icon: "🏦", color: "#5B7567", is_income: false, sort_order: 190, kind: "transfer", flow_role: "saving" },
  { name: "Investing",           icon: "📈", color: "#0d9488", is_income: false, sort_order: 195, kind: "transfer", flow_role: "investing" },

  // ── Catch-all (must stay last) ───────────────────────────────────────────
  { name: "Uncategorized",       icon: "❓", color: "#A8B5AF", is_income: false, sort_order: 999 },
] as const;

/**
 * Idempotent seed — inserts each default category only if a category with
 * the same (user_id, name) doesn't already exist. Safe to call on every
 * sign-in; subsequent calls are no-ops for users who already have them.
 */
export async function seedDefaultCategories(
  userId: string,
  db: D1Database,
): Promise<{ inserted: number }> {
  // Read existing names once — cheap vs N round-trips.
  const { results } = await db
    .prepare("SELECT name FROM categories WHERE user_id = ?")
    .bind(userId)
    .all<{ name: string }>();
  const existing = new Set((results ?? []).map((r) => r.name));

  const toInsert = DEFAULT_CATEGORIES.filter((c) => !existing.has(c.name));
  if (toInsert.length === 0) return { inserted: 0 };

  const stmts = toInsert.map((c) =>
    db
      .prepare(
        "INSERT INTO categories (id, user_id, name, icon, color, is_income, is_archived, sort_order, kind, flow_role) " +
        "VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)",
      )
      .bind(crypto.randomUUID(), userId, c.name, c.icon, c.color, c.is_income ? 1 : 0, c.sort_order, c.kind ?? "expense", c.flow_role ?? null),
  );
  await db.batch(stmts);
  return { inserted: toInsert.length };
}
