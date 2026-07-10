/**
 * Milestone celebration notifications (growth plan WS-4) — the server-side
 * counterpart of the client-only confetti (GoalsDebtsManager) and the
 * net-worth dashboard banner: bell + push for moments the user may not be
 * looking at when they land.
 *
 * All helpers are best-effort: they swallow their own errors (a celebration
 * must never break the mutation that earned it) and route through notify(),
 * which applies the `milestones_enabled` preference gate
 * (lib/notification-prefs.ts, migration 0120) and once-ever dedupe via
 * deterministic ids:
 *
 *   goal-complete-<goalId> · goal-halfway-<goalId> · debt-paidoff-<debtId>
 *   (net-worth rungs: networth-<rungCents>, from the weekly cron)
 *
 * Recipient is the ACTING user (whoever recorded the contribution/payment) —
 * for household goals the dedupe id is per-goal, so each moment fires once
 * total, to whoever triggered it. Call sites `void` these (fire-and-forget).
 */

import { notify } from "@/lib/notifications";
import type { CompoundEnv } from "@/lib/db/env";
import { grantAchievements } from "@/lib/achievements";
import { invalidateProgressCache } from "@/lib/progress";
import { logger } from "@/lib/log";

const log = logger.child({ module: "celebrations" });

/** Silent badge grant riding an already-celebrated moment (the notify()
 *  above IS the celebration — the ledger row just makes it permanent on the
 *  Progress shelf). Best-effort, never blocks the mutation. */
async function grantBadgeQuietly(
  env: CompoundEnv,
  userId: string,
  key: string,
): Promise<void> {
  try {
    const granted = await grantAchievements(env.DB_CORE, userId, [{ key }]);
    if (granted.length > 0) await invalidateProgressCache(env.KV_CACHE, userId);
  } catch { /* never break the celebration path */ }
}

export type GoalCelebration = "completed" | "halfway";

/**
 * Pure threshold decision — exported for tests. Returns the celebration a
 * balance move from prev→new earns, or null. Halfway fires only on the way
 * UP and only short of completion; completion requires actually crossing the
 * target with this move (the dedupe id independently guarantees once-ever,
 * so re-crossings after a withdrawal can't re-fire either).
 */
export function goalCelebrationFor(
  prevCents: number,
  newCents: number,
  targetCents: number,
): GoalCelebration | null {
  if (targetCents <= 0) return null;
  if (prevCents < targetCents && newCents >= targetCents) return "completed";
  const half = targetCents / 2;
  if (newCents < targetCents && prevCents < half && newCents >= half) return "halfway";
  return null;
}

function fmtUsd(cents: number): string {
  return `$${Math.round(cents / 100).toLocaleString("en-US")}`;
}

export async function celebrateGoalProgress(
  env: CompoundEnv,
  input: {
    goalId: string;
    /** The acting user — recipient of the celebration. */
    userId: string;
    prevCents: number;
    newCents: number;
    targetCents: number;
  },
): Promise<void> {
  try {
    const kind = goalCelebrationFor(input.prevCents, input.newCents, input.targetCents);
    if (!kind) return;
    const row = await env.DB_CORE
      .prepare(`SELECT name FROM goals WHERE id = ? LIMIT 1`)
      .bind(input.goalId)
      .first<{ name: string }>();
    const name = row?.name ?? "your goal";

    if (kind === "completed") {
      await notify({
        userId:    input.userId,
        type:      "goal_completed",
        title:     `Goal reached: ${name} 🎉`,
        body:      `You hit your ${fmtUsd(input.targetCents)} target for “${name}.” Money you set aside on purpose — that's how it compounds.`,
        actionUrl: "/app/goals",
        dedupeId:  `goal-complete-${input.goalId}`,
      }, env);
      await grantBadgeQuietly(env, input.userId, "goal_getter");
    } else {
      await notify({
        userId:    input.userId,
        type:      "goal_halfway",
        title:     `Halfway to ${name}`,
        body:      `${fmtUsd(input.newCents)} of ${fmtUsd(input.targetCents)} saved — the second half always feels faster. Keep going.`,
        actionUrl: "/app/goals",
        dedupeId:  `goal-halfway-${input.goalId}`,
      }, env);
    }
  } catch (err) {
    log.warn("celebrate_goal_failed", { goalId: input.goalId, err });
  }
}

export async function celebrateDebtPaidOff(
  env: CompoundEnv,
  input: {
    debtId: string;
    /** The acting user — recipient of the celebration. */
    userId: string;
    prevBalanceCents: number;
    newBalanceCents: number;
  },
): Promise<void> {
  try {
    if (!(input.prevBalanceCents > 0 && input.newBalanceCents === 0)) return;
    const row = await env.DB_CORE
      .prepare(`SELECT name FROM debts WHERE id = ? LIMIT 1`)
      .bind(input.debtId)
      .first<{ name: string }>();
    const name = row?.name ?? "A debt";

    await notify({
      userId:    input.userId,
      type:      "debt_paid_off",
      title:     `${name} is paid off 🎉`,
      body:      "You just eliminated a debt. Every payment that used to service it can now work for your future instead.",
      actionUrl: "/app/debts",
      dedupeId:  `debt-paidoff-${input.debtId}`,
    }, env);
    await grantBadgeQuietly(env, input.userId, "debt_slayer");
  } catch (err) {
    log.warn("celebrate_debt_failed", { debtId: input.debtId, err });
  }
}
