/**
 * Custom method — shared month-summary assembly. One code path builds the
 * per-bucket target-vs-actual rows consumed by the client dashboard API
 * (/api/custom/summary), the coach budget-setup detail, the roster rollup,
 * and the AI summary generators, so the surfaces can't drift.
 *
 * Buckets come from the client's SNAPSHOT; color_ramp is refreshed from the
 * live template when the bucket id still exists there (the one cascading
 * template field). Effective targets: personalized client target >
 * coach-derived (fixed amount, or percentage × income) > null (untargeted).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { dbGetBudgetSetup, type BudgetSetupRow } from "@/lib/budget-methods/setup";
import { dbListBuckets } from "@/lib/budget-methods/custom/templates";
import {
  bucketsWithLiveColors,
  computeCustomSpendForUsers,
  dbGetBucketTargets,
  dbGetCustomClientSetup,
  effectiveTargetCents,
  type CustomClientSetupRow,
  type CustomMonthSpend,
  type SnapshotBucket,
} from "@/lib/budget-methods/custom/setup";
import { staleSnapshotBuckets } from "@/lib/budget-methods/custom/snapshot-validation";

/** Same tolerance the shared status ladder uses. */
export const OVER_TARGET_TOLERANCE = 1.05;

export interface CustomBucketSummary {
  bucket: SnapshotBucket;
  targetCents: number | null;
  actualCents: number;
  txnCount: number;
}

export interface CustomMonthSummary {
  setup: BudgetSetupRow;
  clientSetup: CustomClientSetupRow;
  spend: CustomMonthSpend;
  /** Snapshot buckets (live colors) in sort order, archived last. */
  buckets: CustomBucketSummary[];
  /** Income minus all effective targets; null when income is unknown. */
  unallocatedCents: number | null;
  bucketsOverTarget: number;
  /** Template-origin snapshot buckets the coach has since removed from the
   *  live template (Gap 11). Informational — the snapshot keeps working;
   *  the dashboard shows a divergence banner when > 0. */
  staleBucketCount: number;
}

/** Null when the user isn't on a (started) custom setup. */
export async function buildCustomMonthSummary(
  env: CompoundEnv,
  userId: string,
  monthStart: string,
): Promise<CustomMonthSummary | null> {
  // Spend + targets only need the userId — fan them out with the setup reads
  // so the only second-stage read is the live-bucket list (needs templateId).
  const [setup, clientSetup, targets, spendMap] = await Promise.all([
    dbGetBudgetSetup(env.DB_CORE, userId),
    dbGetCustomClientSetup(env.DB_CORE, userId),
    dbGetBucketTargets(env.DB_CORE, userId),
    computeCustomSpendForUsers([userId], env, monthStart),
  ]);
  if (!setup || setup.budgetMethod !== "custom" || !clientSetup) return null;

  const liveBuckets = await dbListBuckets(env.DB_CORE, clientSetup.templateId);
  const spend = spendMap.get(userId) ?? {
    spentByBucket: new Map<string, number>(),
    countByBucket: new Map<string, number>(),
    transactions:  [],
    unmapped:      [],
  };

  const snapshotBuckets = bucketsWithLiveColors(clientSetup.snapshot, liveBuckets)
    .sort((a, b) => Number(a.archived) - Number(b.archived) || a.sort_order - b.sort_order);

  let bucketsOverTarget = 0;
  let targetsTotal = 0;
  const buckets: CustomBucketSummary[] = snapshotBuckets.map((bucket) => {
    const targetCents = effectiveTargetCents(bucket, targets, setup.monthlyIncomeCents);
    const actualCents = spend.spentByBucket.get(bucket.id) ?? 0;
    if (!bucket.archived && targetCents !== null) {
      targetsTotal += targetCents;
      if (targetCents > 0 && actualCents > targetCents * OVER_TARGET_TOLERANCE) bucketsOverTarget += 1;
    }
    return {
      bucket,
      targetCents,
      actualCents,
      txnCount: spend.countByBucket.get(bucket.id) ?? 0,
    };
  });

  // Income not assigned to any targeted bucket — the "unallocated" virtual
  // bucket (positive only when untargeted buckets leave headroom).
  const unallocatedCents = setup.monthlyIncomeCents !== null
    ? setup.monthlyIncomeCents - targetsTotal
    : null;

  // Gap 11: liveBuckets are already in hand — the staleness check is free.
  const staleBucketCount = staleSnapshotBuckets(clientSetup.snapshot.buckets, liveBuckets).length;

  return { setup, clientSetup, spend, buckets, unallocatedCents, bucketsOverTarget, staleBucketCount };
}
