/**
 * POST /api/goals/[goalId]/roundup
 *
 * Mobile parity for `applyRoundupToGoal` in app/(app)/actions.ts.
 * Writes a `savings_goal_contributions` row + bumps the goal's
 * current amount + flips status to "completed" when target is hit.
 *
 * Body:
 *   { amountCents: int >= 1, <= 10_000 (sanity cap = $100/week) }
 *
 * Household-scoped: the contribution is written against the goal's
 * household_id (NULL for solo users). The two-statement update runs in
 * a single D1 batch.
 *
 * Response:
 *   {
 *     completed: boolean,
 *     newTotal:  number,  // cents, capped at target_amount_cents
 *   }
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import { auditAction } from "@/lib/audit";
import { unauthorized, badRequest, notFound, serverError } from "@/lib/api-error";
import { celebrateGoalProgress } from "@/lib/celebrations";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.goals.roundup" });

const idSchema = z.string().uuid();
const bodySchema = z.object({
  amountCents: z.number().int().min(1).max(100_00),
});

interface GoalRow {
  id:                   string;
  household_id:         string | null;
  target_amount_cents:  number;
  current_amount_cents: number;
  archived_at:          string | null;
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ goalId: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const { goalId } = await params;
  if (!idSchema.safeParse(goalId).success) return badRequest("Invalid id");

  let body: unknown;
  try { body = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const { amountCents } = parsed.data;

  const env = await getEnvAsync();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  const goal = await env.DB_CORE
    .prepare(
      `SELECT id, household_id, target_amount_cents, current_amount_cents, archived_at
       FROM goals WHERE id = ? AND ${scope.sql} LIMIT 1`,
    )
    .bind(goalId, ...scope.binds)
    .first<GoalRow>();
  if (!goal || goal.archived_at) return notFound("Goal not found");

  // Pre-read snapshot drives the status flag (unchanged from prior behavior);
  // the running total itself is incremented atomically in SQL below.
  const preNewTotal = Math.min(Math.max(goal.current_amount_cents + amountCents, 0), goal.target_amount_cents);
  const preStatus   = preNewTotal >= goal.target_amount_cents ? "completed" : "active";

  let newTotal:  number;
  let completed: boolean;
  try {
    // Atomic running-total update — increment off the CURRENT row value IN SQL
    // (clamped to [0, target]) rather than the pre-read snapshot, so two
    // concurrent round-ups each advance the total instead of both starting from
    // the same number and one being lost (stale-read TOCTOU). Mirrors
    // POST /api/goals/[goalId]/contribute; RETURNING hands back the post-update
    // total so the response/celebration reflect the true stored value.
    const batchResults = await env.DB_CORE.batch([
      env.DB_CORE
        .prepare(
          `INSERT INTO savings_goal_contributions
             (id, goal_id, user_id, household_id, amount_cents, note)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          crypto.randomUUID(), goalId, user.id, goal.household_id,
          amountCents, "Round-up savings (weekly)",
        ),
      env.DB_CORE
        .prepare(
          `UPDATE goals SET
             current_amount_cents = MAX(0, MIN(current_amount_cents + ?, target_amount_cents)),
             status = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE id = ?
           RETURNING current_amount_cents`,
        )
        .bind(amountCents, preStatus, goalId),
    ]);
    const updatedRow = (batchResults[1]?.results?.[0] ?? null) as { current_amount_cents: number } | null;
    newTotal  = updatedRow?.current_amount_cents ?? preNewTotal;
    completed = newTotal >= goal.target_amount_cents;
  } catch (err) {
    log.error("batch_failed", { goalId, err });
    return serverError();
  }

  void auditAction({
    userId:       user.id,
    action:       "goal.update",
    resourceType: "goal",
    resourceId:   goalId,
    success:      true,
    metadata:     { source: "roundup", amount_cents: amountCents, completed },
  });

  // Server-side celebration (WS-4): bell + push for completion/halfway.
  void celebrateGoalProgress(env, {
    goalId,
    userId:      user.id,
    prevCents:   goal.current_amount_cents,
    newCents:    newTotal,
    targetCents: goal.target_amount_cents,
  });

  return NextResponse.json({ completed, newTotal });
}
