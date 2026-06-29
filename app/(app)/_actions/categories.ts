"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { toUserMessage } from "@/lib/errors";
import { requireRequestUser } from "@/lib/auth/request-user";
import { getHouseholdKey } from "@/lib/household";
import { invalidateCategoriesForUser, invalidateCategoriesForHousehold } from "@/lib/categories-cache";
import { invalidateDashboardAggCaches } from "@/lib/dashboard-agg-cache";
import { FLOW_ROLES, transferKindForFlowRole, type FlowRole } from "@/lib/categories/flow-role";
import { applyCategorizationRulesForUser } from "@/lib/categories/apply-rules";
import { prepareRuleInput, dbCreateCategoryRule, dbDeleteCategoryRule } from "@/lib/mutations/category-rules";
import { uuid as uuidSchema } from "@/schemas/primitives";
import { flushBookmark } from "@/lib/db/server-session";
import { auditAction } from "@/lib/audit";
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
  // A category edit can change `kind` to/from 'transfer'/'reward', which is the
  // transfer-exclusion set baked into the cached dashboard cashflow aggregate
  // (dash-cf / dash-prevagg). The categories-cache bust does NOT cover those
  // keys, so the dashboard hero would show stale (mis-classified) numbers for up
  // to 6h after reclassifying a saving/investing transfer. Bust them too — this
  // action always writes `kind`, so the bust is correctly scoped to kind edits.
  await invalidateDashboardAggCaches(user.id, env);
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
  // Same audit shape as the REST mirror (PATCH /api/categories/[id]) so
  // "who archived this category" is answerable regardless of client.
  void auditAction({
    userId:       user.id,
    action:       "settings.update",
    resourceType: "category",
    resourceId:   id,
    success:      true,
    metadata:     { op: archive ? "archive" : "unarchive" },
  });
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

  const amountCents = input.amount_cents ?? null;
  const prepared = prepareRuleInput(input.pattern, amountCents);
  if (!prepared.ok) return { error: prepared.message };

  try {
    const { householdId } = await getHouseholdKey(user.id, env);
    await dbCreateCategoryRule(core, user.id, householdId, {
      pattern:     input.pattern,
      matchType:   input.match_type,
      categoryId:  input.category_id,
      amountCents,
    }, prepared.normalized);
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
    // Members can delete rules belonging to their household OR rules they
    // themselves wrote pre-household; seeded defaults get tombstoned so the
    // every-login re-seed doesn't resurrect them (migration 0075). Shared
    // implementation with DELETE /api/category-rules/[ruleId].
    const { householdId } = await getHouseholdKey(user.id, env);
    await dbDeleteCategoryRule(core, user.id, householdId, id);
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

  // Shared engine (also behind POST /api/category-rules/apply) — uses the
  // SAME matchRule logic that Plaid sync uses, so "Apply rules" and sync
  // can't diverge. Cache busting lives inside the helper.
  let applied: number;
  try {
    ({ applied } = await applyCategorizationRulesForUser(user.id, env));
  } catch (err) {
    return { error: toUserMessage(err), applied: 0 };
  }

  if (applied > 0) {
    revalidatePath("/app/transactions");
    revalidatePath("/app/budget");
    revalidatePath("/app");
  }
  return { applied };
}
