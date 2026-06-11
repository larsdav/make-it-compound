/**
 * /api/category-rules — mobile parity for the /app/settings/rules page.
 *
 *   GET  — list the caller's auto-categorization rules (household-scoped:
 *          household rules + the caller's own pre-household solo rules),
 *          each annotated with the same conflict analysis the web page
 *          renders (lib/categories/rule-conflicts).
 *   POST — create a rule (mirrors the `createCategoryRule` Server Action;
 *          shared SQL in lib/mutations/category-rules).
 *
 * Companion routes: DELETE /api/category-rules/[ruleId] and
 * POST /api/category-rules/apply.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getHouseholdKey } from "@/lib/household";
import { analyzeRules, type AnalyzableRule } from "@/lib/categories/rule-conflicts";
import { prepareRuleInput, dbCreateCategoryRule } from "@/lib/mutations/category-rules";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { auditAction } from "@/lib/audit";
import { unauthorized, badRequest, apiError, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";
import type { CategoryRulesResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.category-rules" });

interface RuleRow {
  id:           string;
  pattern:      string;
  match_type:   string;
  category_id:  string;
  amount_cents: number | null;
  entity_id:    string | null;
  created_at:   string | null;
}

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  let rows: RuleRow[];
  try {
    // Rules are household-scoped: a member sees household rules + their own
    // pre-household (solo) rules — same query as the web rules page.
    const { householdId } = await getHouseholdKey(user.id, env);
    const res = householdId
      ? await env.DB_CORE
          .prepare(
            `SELECT id, pattern, match_type, category_id, amount_cents, entity_id, created_at
             FROM category_rules
             WHERE household_id = ? OR (household_id IS NULL AND user_id = ?)
             ORDER BY created_at`,
          )
          .bind(householdId, user.id)
          .all<RuleRow>()
      : await env.DB_CORE
          .prepare(
            `SELECT id, pattern, match_type, category_id, amount_cents, entity_id, created_at
             FROM category_rules WHERE user_id = ?
             ORDER BY created_at`,
          )
          .bind(user.id)
          .all<RuleRow>();
    rows = res.results ?? [];
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }

  const analyzable: AnalyzableRule[] = rows.map((r) => ({
    id:           r.id,
    pattern:      r.pattern,
    matchType:    r.match_type,
    amountCents:  r.amount_cents,
    categoryId:   r.category_id,
    categoryName: null, // mobile resolves names from its categories query
    entityId:     r.entity_id,
    createdAt:    r.created_at,
  }));
  const analysis = analyzeRules(analyzable);

  // Flatten groups + smart rules into one list — mobile renders issues
  // per-row; the web-only group chrome (display names) isn't on the wire.
  const flat = [...analysis.groups.flatMap((g) => g.rules), ...analysis.smartRules];
  const body = {
    rules: flat.map((r) => ({
      id:          r.id,
      pattern:     r.pattern,
      matchType:   r.matchType,
      amountCents: r.amountCents,
      categoryId:  r.categoryId,
      smart:       r.smart,
      fires:       r.fires,
      issues:      r.issues,
      createdAt:   r.createdAt,
    })),
    errorCount:   analysis.errorCount,
    warningCount: analysis.warningCount,
  } satisfies CategoryRulesResponse;
  return jsonPrivate(body);
}

// camelCase wire form of the Server Action's RuleInput.
const createSchema = z.object({
  pattern:     z.string().min(1).max(200),
  matchType:   z.enum(["contains", "startsWith", "exact"]),
  categoryId:  z.string().uuid(),
  amountCents: z.number().int().positive().max(1_000_000_00).nullable().optional(),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const parsed = createSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return badRequest("Invalid input", parsed.error.issues);
  const input = parsed.data;

  const amountCents = input.amountCents ?? null;
  const prepared = prepareRuleInput(input.pattern, amountCents);
  if (!prepared.ok) return apiError(400, prepared.message, { code: prepared.code });

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    const { householdId } = await getHouseholdKey(user.id, env);
    await dbCreateCategoryRule(core, user.id, householdId, {
      pattern:     input.pattern,
      matchType:   input.matchType,
      categoryId:  input.categoryId,
      amountCents,
    }, prepared.normalized);
  } catch (err) {
    log.error("post_failed", { userId: user.id, err });
    return serverError();
  }
  await flushBookmark(core);
  void auditAction({
    userId:       user.id,
    action:       "settings.update",
    resourceType: "category_rule",
    success:      true,
    metadata:     { op: "create" },
  });
  return NextResponse.json({ ok: true }, { status: 201 });
}
