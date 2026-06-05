"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { toUserMessage } from "@/lib/errors";
import { requireRequestUser } from "@/lib/auth/request-user";
import { getHouseholdKey, getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { invalidateCategoriesForUser, invalidateCategoriesForHousehold } from "@/lib/categories-cache";
import { invalidateRecurringCaches } from "@/lib/recurring";
import { normalizeMerchant, isUsableRuleKey } from "@/lib/merchants/normalize";
import { isPaymentNetwork } from "@/lib/merchants/variable-spend";
import { loadRulesForScope, matchRule } from "@/lib/categories/match-rule";
import { FLOW_ROLES, transferKindForFlowRole, type FlowRole } from "@/lib/categories/flow-role";
import { uuid as uuidSchema } from "@/schemas/primitives";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { ledgerForUser } from "@/lib/db/ledger";
import { getDbs } from "./shared";

// ── Categories ────────────────────────────────────────────────────────────────

export type CategoryInput = {
  name: string;
  icon: string | null;
  color: string | null;
  is_income?: boolean;
  /** Cash-flow axis. 'transfer' excludes the category from every savings-rate /
   *  safe-to-spend / cash-flow aggregate (see lib/categories/system). When
   *  omitted it's derived from is_income. 'interest'/'reward' are accepted only
   *  as passthrough so editing a system category doesn't reclassify it. */
  kind?: "expense" | "income" | "transfer" | "interest" | "reward";
  /** Wealth-building reporting tag (orthogonal to kind). A non-null role forces
   *  kind='transfer' — see lib/categories/flow-role. */
  flow_role?: FlowRole | null;
};

const categorySchema = z.object({
  name: z.string().min(1).max(50),
  icon: z.string().max(10),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  is_income: z.boolean().optional(),
  kind: z.enum(["expense", "income", "transfer", "interest", "reward"]).optional(),
  flow_role: z.enum(FLOW_ROLES).nullable().optional(),
});

/**
 * Resolve the canonical `kind` + `is_income` + `flow_role` for a category write
 * from the (looser) form input, enforcing the flow-role→transfer contract that
 * the REST API at /api/categories already applies. A wealth-building flow_role
 * is an internal move, so it forces kind='transfer' regardless of what else was
 * sent — otherwise savings-rate double-counts it as spending (migration 0060).
 */
function resolveCategoryKind(input: CategoryInput): {
  kind: NonNullable<CategoryInput["kind"]>;
  isIncome: 0 | 1;
  flowRole: FlowRole | null;
} {
  const flowRole = input.flow_role ?? null;
  const kind =
    transferKindForFlowRole(flowRole) ??
    input.kind ??
    (input.is_income ? "income" : "expense");
  return { kind, isIncome: kind === "income" ? 1 : 0, flowRole };
}

export async function createCategory(input: CategoryInput) {
  if (!categorySchema.safeParse(input).success) return { error: "Invalid input" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);

  const max = await core
    .prepare("SELECT MAX(sort_order) AS s FROM categories WHERE user_id = ?")
    .bind(user.id)
    .first<{ s: number | null }>();
  const nextSort = (max?.s ?? 0) + 1;
  const { kind, isIncome, flowRole } = resolveCategoryKind(input);

  try {
    await core
      .prepare(
        `INSERT INTO categories
           (id, user_id, household_id, name, icon, color, is_income, kind, flow_role, is_archived, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        user.id,
        householdId,
        input.name,
        input.icon,
        input.color,
        isIncome,
        kind,
        flowRole,
        nextSort,
      )
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  if (householdId) {
    await invalidateCategoriesForHousehold(householdId, env);
  } else {
    await invalidateCategoriesForUser(user.id, env);
  }
  await flushBookmark(core);
  revalidatePath("/app/settings/categories");
  revalidatePath("/app/budget");
  revalidatePath("/app/transactions");
  return {};
}

export async function updateCategory(id: string, input: CategoryInput) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  if (!categorySchema.safeParse(input).success) return { error: "Invalid input" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);
  const { kind, isIncome, flowRole } = resolveCategoryKind(input);

  try {
    await core
      .prepare(
        `UPDATE categories SET name = ?, icon = ?, color = ?, is_income = ?, kind = ?, flow_role = ?
         WHERE id = ?
           AND (user_id = ? OR (household_id IS NOT NULL AND household_id = ?))`,
      )
      .bind(input.name, input.icon, input.color, isIncome, kind, flowRole, id, user.id, householdId)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  if (householdId) {
    await invalidateCategoriesForHousehold(householdId, env);
  } else {
    await invalidateCategoriesForUser(user.id, env);
  }
  await flushBookmark(core);
  revalidatePath("/app/settings/categories");
  revalidatePath("/app/budget");
  revalidatePath("/app/transactions");
  return {};
}

export async function archiveCategory(id: string, archive: boolean) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);

  try {
    await core
      .prepare(
        `UPDATE categories SET is_archived = ?
         WHERE id = ?
           AND (user_id = ? OR (household_id IS NOT NULL AND household_id = ?))`,
      )
      .bind(archive ? 1 : 0, id, user.id, householdId)
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  if (householdId) {
    await invalidateCategoriesForHousehold(householdId, env);
  } else {
    await invalidateCategoriesForUser(user.id, env);
  }
  await flushBookmark(core);
  revalidatePath("/app/settings/categories");
  revalidatePath("/app/budget");
  revalidatePath("/app/transactions");
  return {};
}

// ── Category Rules ────────────────────────────────────────────────────────────

export type RuleInput = {
  pattern: string;
  match_type: string;
  category_id: string;
  /** Optional exact-amount binding (cents). null/undefined = matches any amount.
   *  Required for payment-network merchants (Venmo, Zelle, …) — a wildcard
   *  rule there never fires. See lib/categories/match-rule.ts. */
  amount_cents?: number | null;
};

const ruleSchema = z.object({
  pattern: z.string().min(1).max(200),
  match_type: z.enum(["contains", "startsWith", "exact"]),
  category_id: z.string().uuid(),
  amount_cents: z.number().int().positive().max(1_000_000_00).nullable().optional(),
});

export async function createCategoryRule(input: RuleInput) {
  if (!ruleSchema.safeParse(input).success) return { error: "Invalid input" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();

  const normalized = normalizeMerchant(input.pattern);
  if (!isUsableRuleKey(normalized)) {
    return { error: "Pattern is too short or too long after normalization." };
  }

  // Payment-network merchants (Venmo, Zelle, Cash App, PayPal, Apple Cash)
  // carry many kinds of charges under one name, so the matcher skips
  // any-amount rules for them (match-rule Pass 4). A wildcard rule here would
  // be silently dead — reject it up front with an actionable message.
  const amountCents = input.amount_cents ?? null;
  if (isPaymentNetwork(normalized) && amountCents == null) {
    return { error: "Venmo, Zelle, and similar payment apps need an exact amount — an any-amount rule never matches." };
  }

  try {
    const { householdId } = await getHouseholdKey(user.id, env);
    // ON CONFLICT target MUST list all three columns of the unique index
    // idx_category_rules_scope_pattern_amount (migration 0019):
    // (COALESCE(household_id, user_id), pattern_normalized, COALESCE(amount_cents, -1)).
    // A two-column target raises "ON CONFLICT clause does not match any
    // PRIMARY KEY or UNIQUE constraint" — which previously made this entire
    // server action throw on every call.
    await core
      .prepare(
        `INSERT INTO category_rules
           (id, user_id, household_id, pattern, pattern_normalized, match_type, category_id, amount_cents)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (COALESCE(household_id, user_id), pattern_normalized, COALESCE(amount_cents, -1)) DO UPDATE SET
           pattern     = excluded.pattern,
           match_type  = excluded.match_type,
           category_id = excluded.category_id`,
      )
      .bind(
        crypto.randomUUID(), user.id, householdId,
        input.pattern, normalized, input.match_type, input.category_id, amountCents,
      )
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  await flushBookmark(core);
  revalidatePath("/app/settings/rules");
  return {};
}

export async function deleteCategoryRule(id: string) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  try {
    // Members can delete rules belonging to their household OR rules
    // they themselves wrote pre-household. The composite scope mirrors
    // sharedResourceWhere().
    const { householdId } = await getHouseholdKey(user.id, env);

    // Capture the pattern before deleting so we can tombstone it if it's a
    // seeded default — otherwise seedDefaultCategoryRules re-inserts it on the
    // user's next login (it runs every login). Scope mirrors the DELETE below.
    let deletedPattern: string | null = null;
    if (householdId) {
      const row = await core
        .prepare(
          `SELECT pattern FROM category_rules
           WHERE id = ? AND (household_id = ? OR (household_id IS NULL AND user_id = ?))`,
        )
        .bind(id, householdId, user.id)
        .first<{ pattern: string }>();
      deletedPattern = row?.pattern ?? null;
      await core
        .prepare(
          `DELETE FROM category_rules
           WHERE id = ? AND (household_id = ? OR (household_id IS NULL AND user_id = ?))`,
        )
        .bind(id, householdId, user.id)
        .run();
    } else {
      const row = await core
        .prepare("SELECT pattern FROM category_rules WHERE id = ? AND user_id = ? AND household_id IS NULL")
        .bind(id, user.id)
        .first<{ pattern: string }>();
      deletedPattern = row?.pattern ?? null;
      await core
        .prepare("DELETE FROM category_rules WHERE id = ? AND user_id = ? AND household_id IS NULL")
        .bind(id, user.id)
        .run();
    }

    // Tombstone deleted defaults so they don't re-seed (migration 0075).
    if (deletedPattern) {
      const { DEFAULT_RULE_PATTERNS } = await import("@/lib/onboarding/default-category-rules");
      if (DEFAULT_RULE_PATTERNS.has(deletedPattern)) {
        await core
          .prepare(
            "INSERT OR IGNORE INTO dismissed_default_rules (user_id, pattern) VALUES (?, ?)",
          )
          .bind(user.id, deletedPattern)
          .run();
      }
    }
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  await flushBookmark(core);
  revalidatePath("/app/settings/rules");
  return {};
}

export async function applyCategorizationRules() {
  const user = await requireRequestUser();
  const { env } = await getDbs();
  const ledger = openWriteSession(ledgerForUser(user.id, env));

  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = await getHouseholdReadScope(user.id, env);
  const sc = householdScopeSql(scope, "user_id");

  // Uses the SAME shared matchRule logic that Plaid sync uses (entity-keyed
  // passes first, then pattern-keyed). The previous implementation was a
  // divergent fork that ignored pattern_normalized, ignored amount_cents,
  // and used `'startsWith'` as the match-type literal — none of which
  // matched what sync writes. That meant a user clicking "Apply rules"
  // got fundamentally different results from a sync, and a stale legacy
  // `(VENMO → Daycare)` rule could blanket every Venmo charge here even
  // though sync correctly skipped it. Single source of truth now.
  // Read-only call — use the raw binding (not the session) so external
  // helpers that expect D1Database receive the correct type.
  const rules = await loadRulesForScope(env.DB_CORE, user.id, householdId);

  const uncatRes = await ledger
    .prepare(
      `SELECT id, name, merchant_name, amount_cents,
              merchant_entity_id, counterparty_entity_id
       FROM transactions
       WHERE ${sc.whereClause} AND category_id IS NULL`,
    )
    .bind(...sc.binds)
    .all<{
      id: string; name: string; merchant_name: string | null; amount_cents: number;
      merchant_entity_id: string | null; counterparty_entity_id: string | null;
    }>();

  const uncategorized = uncatRes.results ?? [];

  if (!rules.length || !uncategorized.length) return { applied: 0 };

  const updates: { id: string; category_id: string }[] = [];
  for (const txn of uncategorized) {
    const hit = matchRule(
      {
        rawMerchant:          txn.merchant_name ?? txn.name ?? "",
        amountCents:          txn.amount_cents,
        entityId:             txn.merchant_entity_id,
        counterpartyEntityId: txn.counterparty_entity_id,
      },
      rules,
    );
    if (hit) updates.push({ id: txn.id, category_id: hit.categoryId });
  }

  // Batch updates: one UPDATE per distinct category, scoped to the
  // household so a member's "apply rules" run can update shared rows.
  const byCat = new Map<string, string[]>();
  for (const u of updates) {
    const ids = byCat.get(u.category_id) ?? [];
    ids.push(u.id);
    byCat.set(u.category_id, ids);
  }
  try {
    for (const [category_id, ids] of byCat) {
      const ph = ids.map(() => "?").join(",");
      await ledger
        .prepare(
          `UPDATE transactions SET category_id = ?, ai_confidence = 'high', category_source = 'user'
           WHERE id IN (${ph}) AND ${sc.whereClause}`,
        )
        .bind(category_id, ...ids, ...sc.binds)
        .run();
    }
  } catch (err) {
    return { error: toUserMessage(err), applied: 0 };
  }

  if (updates.length > 0) {
    await invalidateRecurringCaches(user.id, env);
    await flushBookmark(ledger);
    revalidatePath("/app/transactions");
    revalidatePath("/app/budget");
    revalidatePath("/app");
  }
  return { applied: updates.length };
}
