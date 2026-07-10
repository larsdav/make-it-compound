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
import { getHouseholdReadScope } from "@/lib/household";
import { dbGetBudgetSetup, type BudgetSetupRow } from "@/lib/budget-methods/setup";
import { dbListBuckets, type CustomBucketRow } from "@/lib/budget-methods/custom/templates";
import {
  bucketsWithLiveColors,
  computeCustomSpendForUsers,
  mergeCustomMonthSpend,
  dbGetBucketTargets,
  dbGetCustomClientSetup,
  effectiveTargetCents,
  templateSnapshotSchema,
  type CustomClientSetupRow,
  type CustomMonthSpend,
  type SnapshotBucket,
} from "@/lib/budget-methods/custom/setup";
import { staleSnapshotBuckets } from "@/lib/budget-methods/custom/snapshot-validation";
import { CUSTOM_COLOR_RAMPS, type CustomColorRamp, type CustomTargetType } from "@/lib/budget-methods/types";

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

/**
 * Null when the user isn't on a (started) custom setup.
 *
 * Household partner view (Gap 2): `userId` is the BUDGET OWNER — the setup,
 * snapshot, targets and live template are theirs. SPEND, however, spans the
 * whole household: both spouses' own-account transactions are summed into the
 * owner's shared buckets (each member's transactions are mapped under that
 * member, referencing the owner's snapshot bucket ids). Solo users/owners
 * resolve to a single-member scope, so this is unchanged for them.
 *
 * `opts.mapUnmapped` runs the lazy Workers-AI pass over each member's still-
 * unmapped current-month spend (into the owner's snapshot buckets, stamped
 * under the member) before aggregating — the consumer dashboard route passes
 * it; coach/AI callers omit it (read-only).
 */
export async function buildCustomMonthSummary(
  env: CompoundEnv,
  userId: string,
  monthStart: string,
  opts?: { mapUnmapped?: boolean },
): Promise<CustomMonthSummary | null> {
  const scope = await getHouseholdReadScope(userId, env);
  // Spend + targets — fan them out with the setup reads so the only
  // second-stage read is the live-bucket list (needs templateId).
  const [setup, clientSetup, targets, spendMap] = await Promise.all([
    dbGetBudgetSetup(env.DB_CORE, userId),
    dbGetCustomClientSetup(env.DB_CORE, userId),
    dbGetBucketTargets(env.DB_CORE, userId),
    computeCustomSpendForUsers(scope.userIds, env, monthStart),
  ]);
  if (!setup || setup.budgetMethod !== "custom" || !clientSetup) return null;

  // Optional lazy AI pass: map each member's still-unmapped spend into the
  // owner's snapshot buckets (stamped under that member), then re-aggregate.
  let finalSpendMap = spendMap;
  if (opts?.mapUnmapped) {
    const { mapUnmappedToCustomBuckets } = await import("@/lib/budget-methods/custom/categorize");
    const writes = await Promise.all(
      [...spendMap.entries()].map(([uid, s]) =>
        s.unmapped.length === 0
          ? Promise.resolve(0)
          : mapUnmappedToCustomBuckets(env, userId, s.unmapped, "ai", uid).catch(() => 0),
      ),
    );
    if (writes.some((n) => n > 0)) {
      finalSpendMap = await computeCustomSpendForUsers(scope.userIds, env, monthStart);
    }
  }
  const spend = mergeCustomMonthSpend([...finalSpendMap.values()]);

  const liveBuckets = await dbListBuckets(env.DB_CORE, clientSetup.templateId);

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

// ── Batched coach-roster form (many clients per call, 2026-07-10) ──────────

function chunkOwnerIds<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function parseExampleTransactions(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function asCustomColorRamp(raw: string): CustomColorRamp {
  return (CUSTOM_COLOR_RAMPS as readonly string[]).includes(raw) ? (raw as CustomColorRamp) : "gray";
}

/** Mirrors coach-summary.ts's SPEND_CHUNK: custom's transaction query carries
 *  budgetSpendExclusionClause bind cost (household expansion × excluded-
 *  category ids per member), so keep each spend batch conservative — same
 *  reasoning as the zero-based/50-30-20/PYF batched sections in that file. */
const SPEND_CHUNK = 12;

/**
 * Batched coach-roster form of `buildCustomMonthSummary` — computes the
 * month summary for a CHUNK of custom-method clients via IN-queries instead
 * of one `buildCustomMonthSummary()` call per client (each of which issues
 * ~5-7 sequential/parallel D1 round trips: household scope, setup, client
 * setup, targets, spend, and the live-bucket list). A roster of many custom
 * clients made of per-client calls adds up fast; this batches every step
 * across the whole chunk instead. Coach reads are passive — no lazy AI
 * mapping pass (`buildCustomMonthSummary`'s `opts.mapUnmapped` — this
 * function has no equivalent, matching the coach-summary caller, which never
 * passes it today).
 *
 * `setupByUser` is the caller's ALREADY-FETCHED `budget_setup` rows (coach-
 * summary.ts resolves the whole chunk's setups in one batched read before
 * dispatching to per-method enrichment) — reused here instead of a second
 * `budget_setup` IN-query for the same rows. `householdOf` is likewise the
 * caller's already-resolved household expansion (`getHouseholdMembersForUsers`,
 * the same helper the zero-based/50-30-20/PYF sections already use) in place
 * of one `getHouseholdReadScope` call per owner.
 */
export async function buildCustomMonthSummariesForClients(
  env: CompoundEnv,
  ownerIds: string[],
  monthStart: string,
  setupByUser: Map<string, BudgetSetupRow>,
  householdOf: (ownerId: string) => string[],
): Promise<Map<string, CustomMonthSummary | null>> {
  const out = new Map<string, CustomMonthSummary | null>();
  if (ownerIds.length === 0) return out;
  for (const uid of ownerIds) out.set(uid, null);

  const db = env.DB_CORE;
  const ph = ownerIds.map(() => "?").join(",");

  const [clientSetupRows, targetRows] = await Promise.all([
    db
      .prepare(
        `SELECT id, user_id, template_id, template_snapshot, updated_at
         FROM custom_method_client_setup WHERE user_id IN (${ph})`,
      )
      .bind(...ownerIds)
      .all<{ id: string; user_id: string; template_id: string; template_snapshot: string; updated_at: string }>(),
    db
      .prepare(`SELECT user_id, bucket_id, target_value_cents FROM custom_method_bucket_targets WHERE user_id IN (${ph})`)
      .bind(...ownerIds)
      .all<{ user_id: string; bucket_id: string; target_value_cents: number }>(),
  ]);

  const clientSetupByUser = new Map<string, CustomClientSetupRow>();
  for (const r of clientSetupRows.results ?? []) {
    let raw: unknown;
    try { raw = JSON.parse(r.template_snapshot); } catch { continue; }
    const parsed = templateSnapshotSchema.safeParse(raw);
    if (!parsed.success) continue;
    clientSetupByUser.set(r.user_id, {
      id: r.id, userId: r.user_id, templateId: r.template_id, snapshot: parsed.data, updatedAt: r.updated_at,
    });
  }

  const targetsByUser = new Map<string, Map<string, number>>();
  for (const r of targetRows.results ?? []) {
    const m = targetsByUser.get(r.user_id) ?? new Map<string, number>();
    m.set(r.bucket_id, r.target_value_cents);
    targetsByUser.set(r.user_id, m);
  }

  // Live buckets grouped by template — many clients typically share the SAME
  // coach template, so this is a de-duplicated IN-query, not one per client.
  const templateIds = [...new Set([...clientSetupByUser.values()].map((c) => c.templateId))];
  const liveBucketsByTemplate = new Map<string, CustomBucketRow[]>();
  if (templateIds.length > 0) {
    const tPh = templateIds.map(() => "?").join(",");
    const { results } = await db
      .prepare(
        `SELECT id, template_id, name, description, target_type, target_value,
                example_transactions, color_ramp, sort_order, is_archived
         FROM custom_method_buckets WHERE template_id IN (${tPh}) ORDER BY sort_order ASC, name ASC`,
      )
      .bind(...templateIds)
      .all<{
        id: string; template_id: string; name: string; description: string | null;
        target_type: CustomTargetType; target_value: number | null; example_transactions: string | null;
        color_ramp: string; sort_order: number; is_archived: number;
      }>();
    for (const r of results ?? []) {
      const list = liveBucketsByTemplate.get(r.template_id) ?? [];
      list.push({
        id:                  r.id,
        name:                r.name,
        description:         r.description,
        targetType:          r.target_type,
        targetValue:         r.target_value,
        exampleTransactions: parseExampleTransactions(r.example_transactions),
        colorRamp:           asCustomColorRamp(r.color_ramp),
        sortOrder:           r.sort_order,
        isArchived:          r.is_archived === 1,
      });
      liveBucketsByTemplate.set(r.template_id, list);
    }
  }

  // Household-scoped spend for every owner, chunked (mirrors coach-summary's
  // computeSpendChunked helper).
  const allExpanded = [...new Set(ownerIds.flatMap(householdOf))];
  const spendByMember = new Map<string, CustomMonthSpend>();
  for (const c of chunkOwnerIds(allExpanded, SPEND_CHUNK)) {
    for (const [k, v] of await computeCustomSpendForUsers(c, env, monthStart)) spendByMember.set(k, v);
  }

  for (const uid of ownerIds) {
    const setup = setupByUser.get(uid);
    const clientSetup = clientSetupByUser.get(uid);
    if (!setup || setup.budgetMethod !== "custom" || !clientSetup) continue; // stays null

    const spend = mergeCustomMonthSpend(
      householdOf(uid).map((m) => spendByMember.get(m)).filter((s): s is CustomMonthSpend => !!s),
    );
    const liveBuckets = liveBucketsByTemplate.get(clientSetup.templateId) ?? [];
    const targets = targetsByUser.get(uid) ?? new Map<string, number>();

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

    const unallocatedCents = setup.monthlyIncomeCents !== null
      ? setup.monthlyIncomeCents - targetsTotal
      : null;
    const staleBucketCount = staleSnapshotBuckets(clientSetup.snapshot.buckets, liveBuckets).length;

    out.set(uid, { setup, clientSetup, spend, buckets, unallocatedCents, bucketsOverTarget, staleBucketCount });
  }
  return out;
}
