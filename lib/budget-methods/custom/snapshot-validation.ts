/**
 * Snapshot-integrity validation (Gap 11).
 *
 * Custom clients run on a self-contained template SNAPSHOT, so nothing breaks
 * when the coach later edits or removes buckets from the live template — but
 * the divergence is worth SURFACING: the client's structure no longer matches
 * what their coach currently teaches, and a restore brings back a setup the
 * coach may have deliberately moved away from.
 *
 * A snapshot bucket is STALE when it was copied from the coach's template
 * (origin 'template'), is still active in the snapshot, and the live template
 * no longer carries it as an active bucket (archived or hard-deleted).
 * Buckets added by a per-client override (origin 'override') exist ONLY in
 * the snapshot by design and are never stale. Snapshot-archived buckets are
 * already labelled "Archived bucket" and are skipped too.
 *
 * Consumers: the restore endpoint (409 `stale_buckets` until the client
 * acknowledges with force) and the custom dashboard summary
 * (`staleBucketCount` → informational banner). Detection is read-only —
 * mappings and targets keyed to stale bucket ids stay valid (bucket_id is
 * app-enforced, no FK), and the dashboard keeps rendering them from the
 * snapshot. Behavioral contract: specs/budget-methods.md.
 */

import type { D1Queryable } from "@/lib/db/server-session";
import type { CustomClientSetupRow, SnapshotBucket } from "@/lib/budget-methods/custom/setup";

export interface SnapshotIntegrity {
  valid: boolean;
  /** Active template-origin snapshot buckets missing from (or archived on)
   *  the live template, in snapshot sort order. */
  staleBuckets: Array<{ id: string; name: string }>;
}

/** Pure core — callers that already hold the live bucket rows (the summary
 *  builder) use this directly and skip the extra query. */
export function staleSnapshotBuckets(
  snapshotBuckets: SnapshotBucket[],
  liveBuckets: Array<{ id: string; isArchived: boolean }>,
): Array<{ id: string; name: string }> {
  const liveActiveIds = new Set(liveBuckets.filter((b) => !b.isArchived).map((b) => b.id));
  return snapshotBuckets
    .filter((b) => !b.archived && b.origin === "template" && !liveActiveIds.has(b.id))
    .map((b) => ({ id: b.id, name: b.name }));
}

/**
 * Compare a client's snapshot against the live template. The live-bucket read
 * is template-scoped (custom_method_buckets carries no user_id — it is the
 * coach's resource; the caller already resolved the setup row by user_id).
 */
export async function validateSnapshotIntegrity(
  db: D1Queryable,
  clientSetup: CustomClientSetupRow,
): Promise<SnapshotIntegrity> {
  const { results } = await db
    .prepare(`SELECT id, is_archived FROM custom_method_buckets WHERE template_id = ?`)
    .bind(clientSetup.templateId)
    .all<{ id: string; is_archived: number }>();
  const staleBuckets = staleSnapshotBuckets(
    clientSetup.snapshot.buckets,
    (results ?? []).map((r) => ({ id: r.id, isArchived: r.is_archived === 1 })),
  );
  return { valid: staleBuckets.length === 0, staleBuckets };
}
